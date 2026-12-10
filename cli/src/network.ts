import * as readline from "readline";
import { Connection } from "@solana/web3.js";
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { IDL, mainnetBanner, resolveCluster, ResolvedCluster } from "@synapse-io/sdk";

export { mainnetBanner };

export interface NetworkFlags {
  network?: string;
  rpc?: string;
  programId?: string;
  allowPublicMainnetRpc?: boolean;
  yes?: boolean;
}

let current: ResolvedCluster | undefined;

/**
 * Resolve --network, --rpc and --program-id (plus SYNAPSE_RPC_URL and
 * SYNAPSE_PROGRAM_ID). Devnet unless `--network mainnet-beta` is passed.
 * Throws with the SDK's message when mainnet is missing an RPC or program id.
 */
export function resolveCliNetwork(flags: NetworkFlags = {}): ResolvedCluster {
  return resolveCluster({
    network: flags.network,
    rpc: flags.rpc,
    programId: flags.programId,
    allowPublicMainnetRpc: flags.allowPublicMainnetRpc,
  });
}

/**
 * Called once before every command. Prints a loud banner on mainnet and asks
 * the operator to type `mainnet` unless `--yes` is given. Without a TTY and
 * without `--yes`, mainnet is refused.
 */
export async function activateNetwork(flags: NetworkFlags): Promise<ResolvedCluster> {
  const resolved = resolveCliNetwork(flags);
  if (resolved.cluster === "mainnet-beta") {
    process.stderr.write(`\x1b[41m\x1b[97m${mainnetBanner(resolved)}\x1b[0m\n`);
    if (!flags.yes) {
      if (!process.stdin.isTTY) {
        throw new Error("Mainnet needs confirmation. Re-run with --yes in a script, or run it in a terminal.");
      }
      const answer = await ask("Type 'mainnet' to continue: ");
      if (answer.trim() !== "mainnet") throw new Error("Mainnet not confirmed. Nothing was sent.");
    }
  } else if (resolved.cluster === "localnet") {
    process.stderr.write(`[Synapse] network: localnet (${resolved.rpc})\n`);
  }
  current = resolved;
  return resolved;
}

/** The active network. Defaults to devnet for the interactive menus. */
export function getCliNetwork(): ResolvedCluster {
  if (!current) current = resolveCliNetwork({});
  return current;
}

export function cliConnection(): Connection {
  return new Connection(getCliNetwork().rpc, "confirmed");
}

/** An Anchor program bound to the active network's program id. */
export function cliProgram(keypair: Keypair, connection: Connection = cliConnection()): Program<any> {
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  return new Program({ ...(IDL as object), address: getCliNetwork().programId.toBase58() } as any, provider);
}

export function explorerTxUrl(signature: string): string {
  const { cluster, rpc } = getCliNetwork();
  if (cluster === "mainnet-beta") return `https://explorer.solana.com/tx/${signature}`;
  if (cluster === "localnet") {
    return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(rpc)}`;
  }
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function networkLabel(): string {
  return getCliNetwork().cluster;
}

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer); }));
}
