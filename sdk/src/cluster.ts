export type SynapseCluster = "devnet" | "localnet";

const DEFAULT_RPC: Record<SynapseCluster, string> = {
  devnet: "https://api.devnet.solana.com",
  localnet: "http://127.0.0.1:8899",
};

/**
 * Devnet is the default. `localnet` targets a local validator.
 * `rpc` overrides the endpoint. Mainnet is rejected.
 */
export function resolveCluster(options: {
  network?: string;
  rpc?: string;
} = {}): { cluster: SynapseCluster; rpc: string } {
  const requested = options.network ?? "devnet";
  if (requested === "mainnet" || requested === "mainnet-beta") {
    throw new Error(
      "[SDK] Mainnet is not supported. Use devnet, localnet, or pass rpc for a custom dev endpoint."
    );
  }
  if (requested !== "devnet" && requested !== "localnet") {
    throw new Error(`[SDK] Unsupported network '${requested}'. Use "devnet" or "localnet".`);
  }

  const rpc =
    options.rpc ||
    (requested === "devnet" ? process.env.SYNAPSE_RPC_URL : undefined) ||
    DEFAULT_RPC[requested];

  if (/mainnet/i.test(rpc)) {
    throw new Error("[SDK] Mainnet RPC endpoints are not supported.");
  }

  return { cluster: requested, rpc };
}
