import zlib from "zlib";
import { Keypair, PublicKey } from "@solana/web3.js";
import { decrypt, ed25519SecretToCurve25519, ed25519ToCurve25519, encrypt } from "./crypto";
import { ConnectionData } from "./webrtc";

/** Matches `Session::MAX_PAYLOAD_LEN` in the program. */
export const MAX_ENCRYPTED_SESSION_BYTES = 800;

/**
 * Deflate a `{ sdp, type }` JSON blob and seal it with nacl.box.
 * A Chrome data-channel offer with a host candidate and a STUN srflx
 * candidate measured 549 bytes after this transform; the matching answer
 * measured 498. Both sit under the 800-byte program cap.
 */
export function sealConnectionData(
  data: ConnectionData,
  sender: Keypair,
  recipient: PublicKey
): Uint8Array {
  const senderCurveSecret = ed25519SecretToCurve25519(sender.secretKey.slice(0, 32));
  const recipientCurvePublic = ed25519ToCurve25519(recipient.toBytes());
  const compressed = zlib.deflateSync(Buffer.from(JSON.stringify(data)), {
    level: zlib.constants.Z_BEST_COMPRESSION,
  });
  const sealed = encrypt(compressed, senderCurveSecret, recipientCurvePublic);
  if (sealed.length > MAX_ENCRYPTED_SESSION_BYTES) {
    throw new Error(
      `[SDK] Encrypted session payload is ${sealed.length} bytes. The on-chain cap is ${MAX_ENCRYPTED_SESSION_BYTES}.`
    );
  }
  return sealed;
}

export function openConnectionData(
  encrypted: Uint8Array,
  recipient: Keypair,
  sender: PublicKey
): ConnectionData {
  const recipientCurveSecret = ed25519SecretToCurve25519(recipient.secretKey.slice(0, 32));
  const senderCurvePublic = ed25519ToCurve25519(sender.toBytes());
  const decrypted = decrypt(encrypted, recipientCurveSecret, senderCurvePublic);
  const decompressed = zlib.inflateSync(Buffer.from(decrypted));
  return JSON.parse(decompressed.toString("utf-8")) as ConnectionData;
}
