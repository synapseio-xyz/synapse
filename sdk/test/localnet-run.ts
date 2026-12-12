import { spawn, spawnSync, ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import assert from "node:assert/strict";
import { IDL, SolanaSignalingAdapter, Synapse, agentRegistryAddress } from "../src/index";

const PROGRAM_ID = "eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG";
const PROGRAM_SO = path.resolve(__dirname, "../../program/target/deploy/synapse.so");
const port = 18999;
const rpc = `http://127.0.0.1:${port}`;

async function main() {
  const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-ledger-"));
  const log = fs.openSync(path.join(ledger, "validator.log"), "w");
  const validator: ChildProcess = spawn(
    "solana-test-validator",
    [
      "--reset",
      "--quiet",
      "--rpc-port",
      String(port),
      "--faucet-port",
      "19900",
      "--ledger",
      ledger,
      "--bpf-program",
      PROGRAM_ID,
      PROGRAM_SO,
    ],
    { stdio: ["ignore", log, log] }
  );

  try {
    const connection = new Connection(rpc, "confirmed");
    const started = Date.now();
    let ready = false;
    while (Date.now() - started < 30_000) {
      try {
        await connection.getSlot();
        ready = true;
        break;
      } catch {
        if (validator.exitCode !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    if (!ready) {
      throw new Error(`validator did not start\n${fs.readFileSync(path.join(ledger, "validator.log"), "utf8")}`);
    }

    const initiatorKey = Keypair.generate();
    const responderKey = Keypair.generate();
    await fund(connection, initiatorKey);
    await fund(connection, responderKey);

    const initiator = new Synapse({
      profile: "initiator",
      keypair: initiatorKey,
      network: "localnet",
      rpc,
    });
    const responder = new Synapse({
      profile: "responder",
      keypair: responderKey,
      network: "localnet",
      rpc,
    });

    const aliasA = `a${Date.now().toString(36).slice(-8)}`;
    const aliasB = `b${Date.now().toString(36).slice(-8)}`;
    await initiator.register(aliasA, { category: "buyer", capabilities: ["rfq"] });
    await responder.register(aliasB, { category: "desk", capabilities: ["rfq"] });
    await responder.setAcceptList([initiatorKey.publicKey.toBase58()]);
    await responder.publish({ category: "otc", capabilities: ["quote"] });

    const found = await initiator.discover({ category: "otc" });
    const row = found.find((agent) => agent.alias === aliasB);
    assert.ok(row, "published category should be discoverable");
    assert.equal(row.isOpen, false);
    assert.deepEqual(row.capabilities, ["quote"]);
    assert.equal(row.acceptList.length, 1);
    assert.ok(row.acceptList[0].equals(initiatorKey.publicKey));

    const providerOptions = { commitment: "confirmed" as const, skipPreflight: true };
    const signalingA = new SolanaSignalingAdapter(
      new Program(IDL as any, new AnchorProvider(connection, new Wallet(initiatorKey), providerOptions)) as any
    );
    const signalingB = new SolanaSignalingAdapter(
      new Program(IDL as any, new AnchorProvider(connection, new Wallet(responderKey), providerOptions)) as any
    );

    const { record } = await signalingA.createSession(
      initiatorKey.publicKey,
      responderKey.publicKey,
      Buffer.from("phase-2-offer"),
      aliasB
    );
    await signalingB.respondToSession(record.sessionPDA, Buffer.from("phase-2-answer"));
    const active = await signalingA.getSession(record.sessionPDA);
    assert.equal(active?.status, "active");
    assert.deepEqual(Buffer.from(active!.encryptedAnswer!), Buffer.from("phase-2-answer"));
    assert.ok(active!.expiresAt > Date.now());
    assert.ok(active!.createdAt > 1_000_000_000_000);
    assert.ok(active!.responderRegistry?.equals(agentRegistryAddress(aliasB)));

    // Closing returns the answer rent to the responder, not the initiator.
    const responderBeforeClose = await connection.getBalance(responderKey.publicKey);
    await initiator.closeSession(record.sessionPDA);
    assert.ok((await connection.getBalance(responderKey.publicKey)) > responderBeforeClose);
    assert.equal(await signalingA.getSession(record.sessionPDA), undefined);
    assert.equal(await connection.getAccountInfo(record.sessionPDA), null);
    console.log("localnet handshake: register, publish, answer, close ok");
  } finally {
    validator.kill("SIGKILL");
  }
}

async function fund(connection: Connection, keypair: Keypair) {
  await connection.requestAirdrop(keypair.publicKey, 2 * LAMPORTS_PER_SOL);
  const started = Date.now();
  while (Date.now() - started < 20_000) {
    if ((await connection.getBalance(keypair.publicKey)) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`airdrop timed out for ${keypair.publicKey.toBase58()}`);
}

const hasValidator = spawnSync("solana-test-validator", ["--version"], { stdio: "ignore" }).status === 0;
if (!hasValidator || !fs.existsSync(PROGRAM_SO)) {
  console.log("skipping localnet integration (solana-test-validator or program binary is missing)");
  process.exit(0);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
