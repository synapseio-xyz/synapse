import { Keypair, Connection, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

import { demoNetwork } from "./network";

/**
 * Loads a demo identity without ever reading a keypair shipped in the package.
 *
 * Resolution order:
 * 1. `SYNAPSE_WALLET_A` / `SYNAPSE_WALLET_B` (or `SYNAPSE_WALLET_PATH` for any
 *    other name). The value is either a path to a Solana keypair JSON file or
 *    the JSON array itself.
 * 2. An untracked file under `SYNAPSE_WALLET_DIR` (default `<cwd>/.keys`).
 * 3. Generate a new keypair, write it to that untracked path, and request a
 *    devnet airdrop when the balance is low.
 *
 * Previously committed devnet keypairs were removed from the repo. Do not
 * restore them. Git history still contains the secrets; sweep those addresses
 * and treat them as public.
 */
export async function loadOrCreateWallet(name: string): Promise<Keypair> {
  const fromEnv = readEnvWallet(name);
  if (fromEnv) {
    console.log(`[Synapse] Loading identity ${name} from the environment`);
    await ensureDevnetFuel(fromEnv);
    return fromEnv;
  }

  const walletPath = localWalletPath(name);
  let keypair: Keypair;
  if (fs.existsSync(walletPath)) {
    console.log(`[Synapse] Loading identity ${name} from ${walletPath}`);
    keypair = keypairFromFile(walletPath);
  } else {
    console.log(`[Synapse] Generating a new identity for ${name}`);
    keypair = Keypair.generate();
    fs.mkdirSync(path.dirname(walletPath), { recursive: true });
    fs.writeFileSync(walletPath, JSON.stringify(Array.from(keypair.secretKey)));
    console.log(`[Synapse] Wrote untracked keypair to ${walletPath}`);
  }

  await ensureDevnetFuel(keypair);
  return keypair;
}

function readEnvWallet(name: string): Keypair | undefined {
  const raw = envValueFor(name);
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(trimmed) as number[]));
  }
  return keypairFromFile(trimmed);
}

function envValueFor(name: string): string | undefined {
  if (name === "dev-wallet-a" || name.endsWith("-a")) {
    return process.env.SYNAPSE_WALLET_A || process.env.SYNAPSE_WALLET_A_PATH;
  }
  if (name === "dev-wallet-b" || name.endsWith("-b")) {
    return process.env.SYNAPSE_WALLET_B || process.env.SYNAPSE_WALLET_B_PATH;
  }
  return process.env.SYNAPSE_WALLET_PATH;
}

function localWalletPath(name: string): string {
  const dir = process.env.SYNAPSE_WALLET_DIR
    ? path.resolve(process.env.SYNAPSE_WALLET_DIR)
    : path.resolve(process.cwd(), ".keys");
  return path.join(dir, `${name}.json`);
}

function keypairFromFile(walletPath: string): Keypair {
  const secret = JSON.parse(fs.readFileSync(walletPath, "utf-8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

async function ensureDevnetFuel(keypair: Keypair): Promise<void> {
  const { cluster, rpc } = await demoNetwork();
  if (cluster === "mainnet-beta") {
    const connection = new Connection(rpc, "confirmed");
    const balance = await connection.getBalance(keypair.publicKey).catch(() => 0);
    console.log(
      `[Solana] ${keypair.publicKey.toBase58()} holds ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL on mainnet-beta. No airdrop. Fund it yourself.`
    );
    return;
  }
  const connection = new Connection(rpc, "confirmed");
  try {
    const balance = await connection.getBalance(keypair.publicKey);
    if (balance >= 0.05 * LAMPORTS_PER_SOL) return;

    console.log(
      `[Solana] ${keypair.publicKey.toBase58()} is low on ${cluster} SOL. Requesting an airdrop...`
    );
    const signature = await connection.requestAirdrop(keypair.publicKey, 1 * LAMPORTS_PER_SOL);
    const latestBlockhash = await connection.getLatestBlockhash();
    await connection.confirmTransaction({
      signature,
      ...latestBlockhash,
    });
    console.log("[Solana] Airdrop confirmed.");
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `[Solana] Airdrop skipped: ${message}. Fund this keypair manually if the demo needs SOL.`
    );
  }
}
