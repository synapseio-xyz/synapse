import { PublicKey } from "@solana/web3.js";
import { DEVNET_PROGRAM_ID } from "./cluster";

/** PDA of the agent registry for `alias` under the Synapse program. */
export function agentRegistryAddress(alias: string, programId: PublicKey = DEVNET_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("agent"), Buffer.from(alias)],
    programId
  )[0];
}

/**
 * Accept-list glob: `*` matches any run of characters. Every other character
 * is literal, so an alias pattern cannot inject regular-expression syntax.
 */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}
