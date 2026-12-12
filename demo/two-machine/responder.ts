/**
 * Machine B: the market-maker desk. Registers an alias, waits for a handshake
 * on Solana, then answers an RFQ over the WebRTC channel.
 *
 *   npm run demo:responder -- [--network devnet] [--alias <alias>] [--allow <alias>] [--once]
 */
import { Channel } from "@synapse-io/sdk";
import { colors, explorer, flag, hasFlag, logger, setupAgent, solBalance, DemoAgent } from "./common";

const log = logger("B", colors.cyan);
const PRICE = 0.462;

async function main() {
  let agentRef: DemoAgent | undefined;
  const onTx = (signature: string, what: string) => {
    log.step(`tx  ${what}`);
    if (agentRef) log.step(`    ${explorer(signature, agentRef.net)}`);
  };
  const agent = await setupAgent("b", "responder", (sig, what) => onTx(sig, what));
  agentRef = agent;
  const { synapse, keypair, net } = agent;

  const alias = flag("alias") || process.env.DEMO_RESPONDER_ALIAS || `desk-${keypair.publicKey.toBase58().slice(0, 6).toLowerCase()}`;
  log.step(`network ${net.cluster} · program ${net.programId.toBase58()}`);
  log.step(`wallet ${keypair.publicKey.toBase58()} · ${(await solBalance(net, keypair)).toFixed(4)} SOL`);

  try {
    await synapse.register(alias, { category: "otc", capabilities: ["rfq", "quote"] });
    log.ok(`registered alias "${alias}" on Solana`);
  } catch (err: any) {
    if (err?.name !== "AliasTakenError") throw err;
    const owner = await synapse.discover({}).then((rows) => rows.find((r) => r.alias === alias)?.owner);
    if (!owner || !owner.equals(keypair.publicKey)) {
      throw new Error(`Alias "${alias}" belongs to another wallet. Pick another with --alias.`);
    }
    log.step(`alias "${alias}" is already registered to this wallet`);
  }

  const allow = flag("allow");
  if (allow) {
    await synapse.setAcceptList(allow.split(",").map((item) => item.trim()));
    log.ok(`firewall closed: only ${allow} may connect`);
  } else {
    await synapse.setAcceptList(["*"]);
    log.step("firewall open: any agent may connect");
  }

  const once = hasFlag("once");
  let done = false;
  synapse.onConnection(async (channel: Channel, from: string) => {
    log.ok(`incoming handshake from ${from}`);
    log.step("decrypted the encrypted offer from the session account and wrote an encrypted answer");
    channel.onMessage((msg: any) => {
      log.step(`← ${JSON.stringify(msg)}`);
      if (msg.type === "rfq") {
        const reply = { type: "quote", asset: msg.asset, side: msg.side, quantity: msg.quantity, price: PRICE };
        log.step(`→ ${JSON.stringify(reply)}`);
        channel.send(reply);
      } else if (msg.type === "accept") {
        const reply = { type: "fill", asset: msg.asset, quantity: msg.quantity, price: msg.price, simulated: true };
        log.step(`→ ${JSON.stringify(reply)}`);
        channel.send(reply);
      } else if (msg.type === "status" && String(msg.message).toUpperCase() === "SETTLEMENT_ACK") {
        log.ok("deal complete (simulated settlement; no tokens moved)");
        done = true;
        if (once) setTimeout(() => process.exit(0), 1500);
      }
    });
    channel.onClose(() => {
      log.step("channel closed");
      if (once && done) process.exit(0);
    });
  });

  console.log("");
  log.ok(`READY. On machine A run:`);
  console.log(`\n    npm run demo:initiator -- --responder ${alias}${net.cluster === "devnet" ? "" : ` --network ${net.cluster}`}\n`);
  log.step("waiting for a connection (Ctrl+C to stop)...");
  await new Promise(() => undefined);
}

main().catch((err) => {
  log.fail(err?.message || String(err));
  process.exit(1);
});
