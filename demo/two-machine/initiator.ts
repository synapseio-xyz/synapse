/**
 * Machine A: the buyer. Registers an alias, discovers the desk on Solana,
 * performs the encrypted handshake, then runs a scripted RFQ over WebRTC.
 *
 *   npm run demo:initiator -- --responder <alias> [--network devnet] [--alias <alias>]
 */
import { ConnectionTimeoutError, ConnectionRejectedError } from "@synapse-io/sdk";
import { colors, explorer, flag, logger, setupAgent, sleep, solBalance, DemoAgent } from "./common";

const log = logger("A", colors.green);

function waitFor(channel: any, type: string, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for '${type}'`)), timeoutMs);
    const off = channel.onMessage((msg: any) => {
      log.step(`← ${JSON.stringify(msg)}`);
      if (msg.type === type) {
        clearTimeout(timer);
        off();
        resolve(msg);
      }
    });
  });
}

async function main() {
  const responder = flag("responder") || process.env.RESPONDER_ALIAS;
  if (!responder) throw new Error("Pass --responder <alias> (machine B prints the exact command).");

  let agentRef: DemoAgent | undefined;
  const agent = await setupAgent("a", "initiator", (signature, what) => {
    log.step(`tx  ${what}`);
    if (agentRef) log.step(`    ${explorer(signature, agentRef.net)}`);
  });
  agentRef = agent;
  const { synapse, keypair, net } = agent;

  log.step(`network ${net.cluster} · program ${net.programId.toBase58()}`);
  log.step(`wallet ${keypair.publicKey.toBase58()} · ${(await solBalance(net, keypair)).toFixed(4)} SOL`);

  const alias = flag("alias") || `buyer-${keypair.publicKey.toBase58().slice(0, 6).toLowerCase()}`;
  try {
    await synapse.register(alias, { category: "buyer", capabilities: ["rfq"] });
    log.ok(`registered alias "${alias}" on Solana`);
  } catch (err: any) {
    if (err?.name !== "AliasTakenError") throw err;
    log.step(`alias "${alias}" is already registered`);
  }

  const found = await synapse.discover({ category: "otc" });
  log.step(`discovered ${found.length} agent(s) in category "otc":`);
  for (const row of found) {
    log.step(`    ${row.alias.padEnd(24)} ${row.isOpen ? "open" : "closed"}  ${row.owner.toBase58()}`);
  }
  if (!found.some((row) => row.alias === responder)) {
    throw new Error(`"${responder}" is not registered on ${net.cluster}. Is machine B running on the same network?`);
  }

  let channel: any;
  const started = Date.now();
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      log.step(`connecting to "${responder}" (attempt ${attempt}): writing an encrypted offer to Solana...`);
      channel = await synapse.connect(responder);
      break;
    } catch (err: any) {
      if (err instanceof ConnectionRejectedError) throw err;
      const row = found.find((r) => r.alias === responder);
      if (row && !row.isOpen) {
        throw new Error(
          `${responder} has a closed firewall and did not accept this wallet (${err?.message || err}). ` +
            `Ask machine B to restart with --allow ${alias} (or ${keypair.publicKey.toBase58()}).`
        );
      }
      if (err instanceof ConnectionTimeoutError && attempt < 3) {
        log.warn("no answer within 30s, retrying");
        continue;
      }
      throw err;
    }
  }
  log.ok(`encrypted handshake done; P2P channel up in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const sessionPDA = channel.sessionPDA as string;
  log.step(`session account ${sessionPDA}`);

  if (!channel.connected) {
    await new Promise<void>((resolve) => channel.onOpen(() => resolve()));
  }
  // The handshake no longer needs the on-chain session: close it to get the rent back.
  await synapse.closeSession(sessionPDA);
  log.ok("session account closed, rent reclaimed; the chat continues peer to peer");

  const rfq = { type: "rfq", asset: "SYN", side: "buy", quantity: 100000 };
  log.step(`→ ${JSON.stringify(rfq)}`);
  const quote = waitFor(channel, "quote", 20_000);
  channel.send(rfq);
  const q = await quote;

  const accept = { type: "accept", asset: q.asset, quantity: q.quantity, price: q.price };
  log.step(`→ ${JSON.stringify(accept)}`);
  const fill = waitFor(channel, "fill", 20_000);
  channel.send(accept);
  const f = await fill;

  channel.send({ type: "status", message: "SETTLEMENT_ACK" });
  await sleep(500);
  log.ok(`filled ${f.quantity} ${f.asset} @ ${f.price} (simulated settlement)`);
  channel.close();
  process.exit(0);
}

main().catch((err) => {
  log.fail(err?.message || String(err));
  process.exit(1);
});
