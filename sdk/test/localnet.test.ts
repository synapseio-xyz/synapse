import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { spawn, spawnSync, ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { IDL, SolanaSignalingAdapter, Synapse } from "../src/index";

const PROGRAM_ID = "eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG";
const PROGRAM_SO = path.resolve(__dirname, "../../program/target/deploy/synapse.so");
const HAS_VALIDATOR =
  spawnSync("solana-test-validator", ["--version"], { encoding: "utf8" }).status === 0;
const CAN_RUN = fs.existsSync(PROGRAM_SO) && HAS_VALIDATOR;

(CAN_RUN ? describe : describe.skip)("localnet program handshake", { timeout: 120_000 }, () => {

  const port = 18999;
  const faucet = 19900;
  const rpc = `http://127.0.0.1:${port}`;
  let validator: ChildProcess | undefined;
  let ledger = "";

  before(async function () {
    ledger = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-ledger-"));
    const logPath = path.join(ledger, "validator.log");
    const log = fs.openSync(logPath, "w");
    validator = spawn(
      "solana-test-validator",
      [
        "--reset",
        "--quiet",
        "--rpc-port",
        String(port),
        "--faucet-port",
        String(faucet),
        "--ledger",
        ledger,
        "--bpf-program",
        PROGRAM_ID,
        PROGRAM_SO,
      ],
      { stdio: ["ignore", log, log] }
    );

    const connection = new Connection(rpc, "confirmed");
    const started = Date.now();
    while (Date.now() - started < 30_000) {
      try {
        await connection.getSlot();
        return;
      } catch {
        if (validator.exitCode !== null) {
          throw new Error(`validator exited\n${fs.readFileSync(logPath, "utf8")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    throw new Error(`validator did not start\n${fs.readFileSync(logPath, "utf8")}`);
  });

  after(() => {
    validator?.kill("SIGKILL");
    for (const handle of (process as any)._getActiveHandles?.() ?? []) {
      handle.destroy?.();
      handle.close?.();
    }
  });

  it("registers, keeps the firewall across publish, then handshakes and closes", async () => {
    const connection = new Connection(rpc, "confirmed");
    const programInfo = await connection.getAccountInfo(new PublicKey(PROGRAM_ID));
    if (!programInfo) {
      throw new Error(`program ${PROGRAM_ID} is not loaded on the local validator`);
    }
    const initiatorKey = Keypair.generate();
    const responderKey = Keypair.generate();
    await airdrop(connection, initiatorKey);
    await airdrop(connection, responderKey);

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
    await explain("register initiator", () =>
      initiator.register(aliasA, { category: "buyer", capabilities: ["rfq"] })
    );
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
    const providerA = new AnchorProvider(connection, new Wallet(initiatorKey), providerOptions);
    const providerB = new AnchorProvider(connection, new Wallet(responderKey), providerOptions);
    const signalingA = new SolanaSignalingAdapter(new Program(IDL as any, providerA) as any);
    const signalingB = new SolanaSignalingAdapter(new Program(IDL as any, providerB) as any);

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

    await initiator.closeSession(record.sessionPDA);
    assert.equal(await signalingA.getSession(record.sessionPDA), undefined);
    assert.equal(await connection.getAccountInfo(record.sessionPDA), null);
  });
});

async function explain(label: string, fn: () => Promise<unknown>) {
  try {
    return await fn();
  } catch (error) {
    const err = error as { message?: string; logs?: string[]; getLogs?: () => Promise<string[]> };
    let logs = err.logs || [];
    if (err.getLogs) {
      try {
        logs = await err.getLogs();
      } catch {
        logs = err.logs || [];
      }
    }
    throw new Error(`${label}: ${err.message}\n${logs.join("\n")}`);
  }
}

async function airdrop(connection: Connection, keypair: Keypair) {
  const signature = await connection.requestAirdrop(keypair.publicKey, 2 * LAMPORTS_PER_SOL);
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({
    signature,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  });
}
