/**
 * Rehearse the two-machine demo on one computer: the responder and the
 * initiator run as two separate processes with separate wallets.
 *
 *   npm run demo:two-machine                       # localnet, starts its own validator
 *   npm run demo:two-machine -- --network devnet   # real devnet (needs the 0.2.0 program deployed)
 *
 * Localnet needs `solana-test-validator` on PATH and `anchor build` done once
 * (program/target/deploy/synapse.so). Wallets are generated in a temp dir.
 */
import { spawn, ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Connection } from "@solana/web3.js";

const root = path.resolve(__dirname, "../..");
const args = process.argv.slice(2);
const network = (args.includes("--network") ? args[args.indexOf("--network") + 1] : "localnet") || "localnet";
// `--allow <list>` is passed to the responder; `--expect-reject` then expects the initiator to fail.
const allow = args.includes("--allow") ? args[args.indexOf("--allow") + 1] : undefined;
const expectReject = args.includes("--expect-reject");
const PROGRAM_ID = "eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG";
const PROGRAM_SO = path.join(root, "program/target/deploy/synapse.so");
const port = 18998;
const rpc = `http://127.0.0.1:${port}`;

function child(file: string, extra: string[], env: NodeJS.ProcessEnv, tag: string): ChildProcess {
  const proc = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(__dirname, file), ...extra],
    { cwd: root, env: { ...process.env, TS_NODE_PROJECT: path.join(root, "demo/tsconfig.json"), ...env }, stdio: ["ignore", "pipe", "pipe"] }
  );
  const pipe = (stream: NodeJS.ReadableStream | null, out: NodeJS.WriteStream) =>
    stream?.on("data", (chunk) => out.write(String(chunk)));
  pipe(proc.stdout, process.stdout);
  pipe(proc.stderr, process.stderr);
  proc.on("error", (err) => console.error(`[${tag}] failed to start: ${err.message}`));
  return proc;
}

async function main() {
  if (network !== "localnet" && network !== "devnet") throw new Error("Rehearsal supports --network localnet or devnet.");
  const walletDir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-demo-keys-"));
  const alias = `rehearsal-${Math.random().toString(36).slice(2, 8)}`;
  const netArgs = network === "localnet" ? ["--network", "localnet", "--rpc", rpc] : ["--network", "devnet"];
  const env = { SYNAPSE_WALLET_DIR: walletDir };
  let validator: ChildProcess | undefined;
  let responder: ChildProcess | undefined;
  const cleanup = () => {
    responder?.kill("SIGKILL");
    validator?.kill("SIGKILL");
    fs.rmSync(walletDir, { recursive: true, force: true });
  };

  try {
    if (network === "localnet") {
      if (!fs.existsSync(PROGRAM_SO)) throw new Error("Build the program first: cd program && anchor build");
      const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-demo-ledger-"));
      validator = spawn(
        "solana-test-validator",
        ["--reset", "--quiet", "--rpc-port", String(port), "--faucet-port", "19901", "--ledger", ledger, "--bpf-program", PROGRAM_ID, PROGRAM_SO],
        { stdio: "ignore" }
      );
      const connection = new Connection(rpc, "confirmed");
      const started = Date.now();
      for (;;) {
        try { await connection.getSlot(); break; } catch {
          if (Date.now() - started > 40_000 || validator.exitCode !== null) throw new Error("solana-test-validator did not start");
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      console.log("[rehearsal] local validator is up");
    }

    // Different wallet files per role: the responder uses wallet B, the initiator wallet A.
    responder = child("responder.ts", ["--alias", alias, ...(expectReject ? [] : ["--once"]), ...(allow ? ["--allow", allow] : []), ...netArgs], env, "B");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("responder did not become ready in 90s")), 90_000);
      responder!.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("READY")) { clearTimeout(timer); resolve(); }
      });
      responder!.on("exit", (code) => { clearTimeout(timer); reject(new Error(`responder exited early (${code})`)); });
    });

    const initiator = child("initiator.ts", ["--responder", alias, ...netArgs], env, "A");
    const code = await new Promise<number>((resolve) => initiator.on("exit", (c) => resolve(c ?? 1)));
    if (expectReject) {
      console.log(`\n[rehearsal] initiator exit ${code} (a non-zero exit is the expected result)`);
      cleanup();
      process.exit(code !== 0 ? 0 : 1);
    }
    const responderCode = await new Promise<number | null>((resolve) => {
      if (responder!.exitCode !== null) return resolve(responder!.exitCode);
      const timer = setTimeout(() => resolve(null), 10_000);
      responder!.on("exit", (c) => { clearTimeout(timer); resolve(c); });
    });
    console.log(`\n[rehearsal] initiator exit ${code}, responder exit ${responderCode}`);
    cleanup();
    process.exit(code === 0 && responderCode === 0 ? 0 : 1);
  } catch (err: any) {
    console.error(`[rehearsal] ${err.message}`);
    cleanup();
    process.exit(1);
  }
}

main();
