import { PublicKey } from "@solana/web3.js";
import IDL from "./idl.json";

export type SynapseCluster = "devnet" | "localnet" | "mainnet-beta";

/** Program id baked into the committed IDL. This is the devnet deployment. */
export const DEVNET_PROGRAM_ID = new PublicKey((IDL as { address: string }).address);

const DEFAULT_RPC: Record<Exclude<SynapseCluster, "mainnet-beta">, string> = {
  devnet: "https://api.devnet.solana.com",
  localnet: "http://127.0.0.1:8899",
};

/** Rate-limited public endpoints that must not carry production traffic. */
const PUBLIC_MAINNET_HOSTS = new Set([
  "api.mainnet-beta.solana.com",
  "api.mainnet.solana.com",
  "mainnet-beta.solana.com",
]);

export interface ResolveClusterOptions {
  /** `devnet` (default), `localnet`, or `mainnet-beta` (explicit opt-in). */
  network?: string;
  /** RPC endpoint. Falls back to `SYNAPSE_RPC_URL`, then the cluster default. */
  rpc?: string;
  /** Program id. Falls back to `SYNAPSE_PROGRAM_ID`. Required on mainnet-beta. */
  programId?: string | PublicKey;
  /**
   * Allow the public api.mainnet-beta.solana.com endpoint.
   * Also enabled by `SYNAPSE_ALLOW_PUBLIC_MAINNET_RPC=1`.
   */
  allowPublicMainnetRpc?: boolean;
}

export interface ResolvedCluster {
  cluster: SynapseCluster;
  rpc: string;
  programId: PublicKey;
}

/**
 * Resolve the network, RPC endpoint and program id.
 *
 * - Devnet is the default. `localnet` targets a local validator.
 * - Mainnet is an explicit opt-in: `network: "mainnet-beta"` only. No
 *   environment variable can switch the cluster, so a stray `.env` cannot
 *   point an agent at mainnet.
 * - On mainnet-beta the caller must supply an RPC endpoint (`rpc` or
 *   `SYNAPSE_RPC_URL`) and a program id (`programId` or `SYNAPSE_PROGRAM_ID`).
 *   The public api.mainnet-beta.solana.com endpoint is refused unless
 *   `allowPublicMainnetRpc` is set. The endpoint must use https.
 * - On other clusters, an RPC URL that looks like mainnet is rejected.
 */
export function resolveCluster(
  options: ResolveClusterOptions = {},
  env: Record<string, string | undefined> = process.env
): ResolvedCluster {
  const cluster = normalizeNetwork(options.network);
  const envRpc = clean(env.SYNAPSE_RPC_URL);
  const envProgram = clean(env.SYNAPSE_PROGRAM_ID);
  const programInput = options.programId ?? envProgram;

  if (cluster === "mainnet-beta") {
    const rpc = clean(options.rpc) ?? envRpc;
    if (!rpc) {
      throw new Error(
        "[SDK] network 'mainnet-beta' needs an RPC endpoint. Pass rpc or set SYNAPSE_RPC_URL to a private provider URL."
      );
    }
    assertMainnetRpc(rpc, options.allowPublicMainnetRpc ?? env.SYNAPSE_ALLOW_PUBLIC_MAINNET_RPC === "1");
    if (!programInput) {
      throw new Error(
        "[SDK] network 'mainnet-beta' needs the mainnet program id. Pass programId or set SYNAPSE_PROGRAM_ID. " +
          "There is no default: the program is not deployed to mainnet yet. See docs/MAINNET.md."
      );
    }
    return { cluster, rpc, programId: parseProgramId(programInput) };
  }

  const rpc = clean(options.rpc) ?? (cluster === "devnet" ? envRpc : undefined) ?? DEFAULT_RPC[cluster];
  if (/mainnet/i.test(rpc)) {
    throw new Error(
      `[SDK] The RPC endpoint looks like mainnet but network is '${cluster}'. Use network: "mainnet-beta" to opt in explicitly.`
    );
  }
  return {
    cluster,
    rpc,
    programId: programInput ? parseProgramId(programInput) : DEVNET_PROGRAM_ID,
  };
}

function normalizeNetwork(network: string | undefined): SynapseCluster {
  const requested = network ?? "devnet";
  if (requested === "mainnet" || requested === "mainnet-beta") return "mainnet-beta";
  if (requested === "devnet" || requested === "localnet") return requested;
  throw new Error(
    `[SDK] Unsupported network '${requested}'. Use "devnet", "localnet" or "mainnet-beta".`
  );
}

function assertMainnetRpc(rpc: string, allowPublic: boolean): void {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    throw new Error(`[SDK] Invalid mainnet RPC URL '${rpc}'.`);
  }
  if (url.protocol !== "https:") {
    throw new Error("[SDK] The mainnet RPC endpoint must use https.");
  }
  if (PUBLIC_MAINNET_HOSTS.has(url.hostname) && !allowPublic) {
    throw new Error(
      `[SDK] ${url.hostname} is the public, rate-limited mainnet endpoint and is refused by default. ` +
        "Use a private RPC provider, or set allowPublicMainnetRpc: true (SYNAPSE_ALLOW_PUBLIC_MAINNET_RPC=1) for a quick test."
    );
  }
}

function parseProgramId(value: string | PublicKey): PublicKey {
  if (value instanceof PublicKey) return value;
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`[SDK] '${value}' is not a valid program id (expected a base58 public key).`);
  }
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** A loud, plain-text warning for CLIs and demos that are about to use mainnet-beta. */
export function mainnetBanner(resolved: ResolvedCluster): string {
  const host = new URL(resolved.rpc).hostname;
  const bar = "!".repeat(64);
  return [
    "",
    bar,
    "!!  MAINNET-BETA: THIS USES REAL SOL                              !!",
    bar,
    `  Program : ${resolved.programId.toBase58()}`,
    `  RPC     : ${host}`,
    "  Transactions are final and cost real money.",
    "  Read the pre-mainnet checklist in docs/MAINNET.md first.",
    bar,
    "",
  ].join("\n");
}
