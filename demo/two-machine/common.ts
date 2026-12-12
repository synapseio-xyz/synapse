import { Keypair, LAMPORTS_PER_SOL, Connection } from "@solana/web3.js";
import { ResolvedCluster, Synapse } from "@synapse-io/sdk";
import { demoNetwork, parseFlags } from "../shared/network";
import { loadOrCreateWallet } from "../shared/wallet";

const C = { dim: "\x1b[2m", green: "\x1b[32m", cyan: "\x1b[36m", yellow: "\x1b[33m", red: "\x1b[31m", bold: "\x1b[1m", off: "\x1b[0m" };

export function logger(tag: string, color: string) {
  const stamp = () => new Date().toISOString().slice(11, 19);
  return {
    step: (message: string) => console.log(`${C.dim}${stamp()}${C.off} ${color}[${tag}]${C.off} ${message}`),
    ok: (message: string) => console.log(`${C.dim}${stamp()}${C.off} ${color}[${tag}]${C.off} ${C.green}${message}${C.off}`),
    warn: (message: string) => console.log(`${C.dim}${stamp()}${C.off} ${color}[${tag}]${C.off} ${C.yellow}${message}${C.off}`),
    fail: (message: string) => console.error(`${C.dim}${stamp()}${C.off} ${color}[${tag}]${C.off} ${C.red}${message}${C.off}`),
  };
}
export const colors = C;

export function flag(name: string, fallback?: string): string | undefined {
  const argv = process.argv.slice(2);
  const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const at = argv.indexOf(`--${name}`);
  if (at >= 0 && argv[at + 1] && !argv[at + 1].startsWith("--")) return argv[at + 1];
  return fallback;
}

export function hasFlag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

export function explorer(signature: string, net: ResolvedCluster): string {
  if (net.cluster === "mainnet-beta") return `https://explorer.solana.com/tx/${signature}`;
  if (net.cluster === "localnet") {
    return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(net.rpc)}`;
  }
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export interface DemoAgent {
  synapse: Synapse;
  keypair: Keypair;
  net: ResolvedCluster;
}

/** Network, wallet (SYNAPSE_WALLET_A or _B) and a Synapse instance for a scripted role. */
export async function setupAgent(role: "a" | "b", profile: string, onTx: (sig: string, what: string) => void): Promise<DemoAgent> {
  const net = await demoNetwork();
  const keypair = await loadOrCreateWallet(role === "a" ? "dev-wallet-a" : "dev-wallet-b");
  const synapse = new Synapse({
    profile,
    keypair,
    network: net.cluster,
    rpc: net.rpc,
    programId: net.programId,
    onTransaction: onTx,
  });
  return { synapse, keypair, net };
}

export async function solBalance(net: ResolvedCluster, keypair: Keypair): Promise<number> {
  const lamports = await new Connection(net.rpc, "confirmed").getBalance(keypair.publicKey);
  return lamports / LAMPORTS_PER_SOL;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { demoNetwork, parseFlags };
