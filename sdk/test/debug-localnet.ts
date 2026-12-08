import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { IDL, Synapse } from "../src/index";
import util from "util";

const PROGRAM_ID = "eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG";
const SO = require("path").resolve(__dirname, "../../program/target/deploy/synapse.so");
const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "syn-dbg-"));
const log = fs.openSync(path.join(ledger, "v.log"), "a");
const port = 18999;
const child = spawn(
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
    SO,
  ],
  { stdio: ["ignore", log, log] }
);
const rpc = `http://127.0.0.1:${port}`;
const connection = new Connection(rpc, "confirmed");

async function main() {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    try {
      await connection.getSlot();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  const info = await connection.getAccountInfo(new PublicKey(PROGRAM_ID));
  console.log(
    "program",
    info && { owner: info.owner.toBase58(), executable: info.executable, len: info.data.length, data: info.data.toString("hex") }
  );
  if (info && info.data.length >= 36) {
    const programData = new PublicKey(info.data.subarray(4, 36));
    const dataAcc = await connection.getAccountInfo(programData);
    console.log(
      "programdata",
      programData.toBase58(),
      dataAcc && { owner: dataAcc.owner.toBase58(), executable: dataAcc.executable, len: dataAcc.data.length }
    );
  }
  const kp = Keypair.generate();
  await connection.requestAirdrop(kp.publicKey, 2 * LAMPORTS_PER_SOL);
  for (let i = 0; i < 40; i++) {
    const bal = await connection.getBalance(kp.publicKey);
    if (bal > 0) {
      console.log("balance", bal);
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const provider = new AnchorProvider(connection, new Wallet(kp), { commitment: "confirmed" });
  const program = new Program(IDL as any, provider);
  const alias = "dbgagent";
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("agent"), Buffer.from(alias)],
    new PublicKey(PROGRAM_ID)
  );
  try {
    const sig = await (program.methods as any)
      .registerAgent(alias, "desk", ["rfq"])
      .accounts({
        agentRegistry: pda,
        owner: kp.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .rpc({ skipPreflight: true });
    console.log("registered", sig);
  } catch (error: any) {
    console.log("REGISTER FAIL", error.message);
    console.log(util.inspect(error, { depth: 4 }).slice(0, 3000));
  }
  void Synapse;
  child.kill("SIGKILL");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  child.kill("SIGKILL");
  process.exit(1);
});
setTimeout(() => {
  child.kill("SIGKILL");
  process.exit(2);
}, 40000);
