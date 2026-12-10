import * as readline from "readline";
import { mainnetBanner, resolveCluster, ResolvedCluster } from "@synapse-io/sdk";

/**
 * Network selection for the demo agents.
 *
 *   --network devnet|localnet|mainnet-beta   (default devnet)
 *   --rpc <url>                              (or SYNAPSE_RPC_URL)
 *   --program-id <pubkey>                    (or SYNAPSE_PROGRAM_ID)
 *   --yes                                    skip the mainnet confirmation
 *
 * Mainnet is only selected by an explicit `--network mainnet-beta`. An
 * environment variable cannot turn it on.
 */
let pending: Promise<ResolvedCluster> | undefined;

export function demoNetwork(argv: string[] = process.argv.slice(2)): Promise<ResolvedCluster> {
  if (!pending) pending = resolveDemoNetwork(argv);
  return pending;
}

export function parseFlags(argv: string[]) {
  const value = (name: string): string | undefined => {
    const inline = argv.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const at = argv.indexOf(name);
    return at >= 0 && argv[at + 1] && !argv[at + 1].startsWith("--") ? argv[at + 1] : undefined;
  };
  return {
    network: value("--network"),
    rpc: value("--rpc"),
    programId: value("--program-id"),
    yes: argv.includes("--yes"),
    allowPublicMainnetRpc: argv.includes("--allow-public-mainnet-rpc"),
  };
}

async function resolveDemoNetwork(argv: string[]): Promise<ResolvedCluster> {
  const flags = parseFlags(argv);
  const resolved = resolveCluster({
    network: flags.network,
    rpc: flags.rpc,
    programId: flags.programId,
    allowPublicMainnetRpc: flags.allowPublicMainnetRpc,
  });
  if (resolved.cluster === "mainnet-beta") {
    console.error(`\x1b[41m\x1b[97m${mainnetBanner(resolved)}\x1b[0m`);
    console.error("The demo registers aliases and opens sessions. Each costs real SOL in rent and fees.");
    if (!flags.yes) {
      if (!process.stdin.isTTY) {
        throw new Error("Mainnet needs confirmation. Pass --yes in a script, or run in a terminal.");
      }
      const answer = await ask("Type 'mainnet' to continue: ");
      if (answer.trim() !== "mainnet") throw new Error("Mainnet not confirmed. Nothing was sent.");
    }
  } else if (resolved.cluster === "localnet") {
    console.log(`[Synapse] demo network: localnet (${resolved.rpc})`);
  }
  return resolved;
}

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer); }));
}
