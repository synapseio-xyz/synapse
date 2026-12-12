import Peer from "simple-peer";
import { IceServer, resolveIceServers } from "./ice";

/**
 * WRTC Wrapper for Node.js environments.
 * In a real production deployment, the developer ensures 'wrtc' is installed.
 * The SDK loads it lazily to avoid breaking the CLI for users who don't need P2P.
 */
function getWrtc() {
  // `wrtc` 0.4.x has no prebuilt binaries for current Node releases.
  // `@roamhq/wrtc` is a maintained fork with the same API.
  for (const name of ["wrtc", "@roamhq/wrtc"]) {
    try {
      return require(name);
    } catch {
      // try the next implementation
    }
  }
  throw new Error(
    "[Synapse SDK] No WebRTC implementation found. " +
    "P2P in Node.js needs 'wrtc' or '@roamhq/wrtc'. " +
    "Run 'npm install @roamhq/wrtc' to enable P2P communication."
  );
}

export interface ConnectionData {
  sdp: string;
  type: "offer" | "answer";
}

export interface WebRTCConnection {
  peer: Peer.Instance;
  data: ConnectionData;
}

function iceConfig(iceServers?: IceServer[]): RTCConfiguration {
  return { iceServers: iceServers && iceServers.length > 0 ? iceServers : resolveIceServers() };
}

export async function createOffer(iceServers?: IceServer[]): Promise<WebRTCConnection> {
  const wrtc = getWrtc();
  return new Promise((resolve, reject) => {
    const peer = new Peer({
      initiator: true,
      trickle: false,
      config: iceConfig(iceServers),
      wrtc,
    });

    peer.on("signal", (data) => {
      if (data.type === "offer") {
        resolve({ peer, data: { sdp: data.sdp!, type: "offer" } });
      }
    });

    peer.on("error", (err) => reject(err));
  });
}

export async function createAnswer(
  offerData: ConnectionData,
  iceServers?: IceServer[]
): Promise<WebRTCConnection> {
  const wrtc = getWrtc();
  return new Promise((resolve, reject) => {
    const peer = new Peer({
      initiator: false,
      trickle: false,
      config: iceConfig(iceServers),
      wrtc,
    });

    peer.signal(offerData);

    peer.on("signal", (data) => {
      if (data.type === "answer") {
        resolve({ peer, data: { sdp: data.sdp!, type: "answer" } });
      }
    });

    peer.on("error", (err) => reject(err));
  });
}

export async function completeConnection(
  peer: Peer.Instance,
  answerData: ConnectionData,
): Promise<Peer.Instance> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error("[WebRTC] Handshake timeout")), 15000);
    peer.signal(answerData);
    peer.on("connect", () => {
      clearTimeout(timeoutId);
      resolve(peer);
    });
    peer.on("error", (err) => {
      clearTimeout(timeoutId);
      reject(err);
    });
  });
}
