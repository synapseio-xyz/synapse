import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Keypair } from "@solana/web3.js";
import { mainnetBanner, resolveCliNetwork } from "../src/network";

const CLI = path.resolve(__dirname, "../dist/cli/src/index.js");
const PROGRAM = Keypair.generate().publicKey.toBase58();
const RPC = "https://rpc.example.com/key";

function run(args: string[], env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-cli-"));
  const clean = { ...process.env };
  for (const key of ["SYNAPSE_RPC_URL", "SYNAPSE_PROGRAM_ID", "SYNAPSE_ALLOW_PUBLIC_MAINNET_RPC"]) delete clean[key];
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    stdin: "ignore",
    env: { ...clean, HOME: home, ...env },
    timeout: 30_000,
  } as any);
}

describe("cli network resolution", () => {
  it("defaults to devnet and never switches to mainnet by itself", () => {
    delete process.env.SYNAPSE_RPC_URL;
    delete process.env.SYNAPSE_PROGRAM_ID;
    assert.equal(resolveCliNetwork({}).cluster, "devnet");
    assert.throws(() => resolveCliNetwork({ network: "mainnet-beta" }), /needs an RPC endpoint/);
    assert.throws(() => resolveCliNetwork({ network: "mainnet-beta", rpc: RPC }), /program id/);
    const ok = resolveCliNetwork({ network: "mainnet-beta", rpc: RPC, programId: PROGRAM });
    assert.equal(ok.cluster, "mainnet-beta");
    assert.match(mainnetBanner(ok), /MAINNET-BETA: THIS USES REAL SOL/);
    assert.match(mainnetBanner(ok), new RegExp(PROGRAM));
  });
});

describe("synapse CLI on mainnet-beta", () => {
  it("refuses without an RPC endpoint, a program id, or a private endpoint", () => {
    let result = run(["--network", "mainnet-beta", "balance", "--json"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /needs an RPC endpoint/);

    result = run(["--network", "mainnet-beta", "--rpc", RPC, "balance", "--json"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /needs the mainnet program id/);

    result = run([
      "--network", "mainnet-beta", "--rpc", "https://api.mainnet-beta.solana.com",
      "--program-id", PROGRAM, "--yes", "balance", "--json",
    ]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /public, rate-limited/);
  });

  it("is not selected by an environment variable alone", () => {
    const result = run(["balance", "--json"], {
      SYNAPSE_RPC_URL: "https://api.mainnet-beta.solana.com",
      SYNAPSE_PROGRAM_ID: PROGRAM,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /looks like mainnet/);
  });

  it("prints the banner and needs confirmation without a terminal", () => {
    const result = run(["--network", "mainnet-beta", "--rpc", RPC, "--program-id", PROGRAM, "balance", "--json"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /MAINNET-BETA: THIS USES REAL SOL/);
    assert.match(result.stderr, /needs confirmation/);
  });

  it("has no airdrop on mainnet", () => {
    const result = run([
      "--network", "mainnet-beta", "--rpc", RPC, "--program-id", PROGRAM, "--yes",
      "airdrop", "--file", "/dev/null", "--json",
    ]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no airdrops on mainnet-beta/);
  });
});
