import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import fs from "fs";
import os from "os";
import path from "path";
import { resolveCluster } from "../src/cluster";
import { FileRegistryAdapter, FileSignalingAdapter } from "../src/file-adapters";
import { resolveIceServers } from "../src/ice";
import { Synapse } from "../src/index";
import { InMemorySignalingAdapter } from "../src/signaling";
import { agentRegistryAddress, globToRegExp } from "../src/firewall";
import { ConnectionRejectedError } from "../src/errors";
import { SessionManager } from "../src/session-manager";
import { MAX_ENCRYPTED_SESSION_BYTES, sealConnectionData } from "../src/payload";
import { chainUnixSecondsToMs, isSessionExpired } from "../src/time";

const CHROME_OFFER = `v=0
o=- 8254028429583069409 2 IN IP4 127.0.0.1
s=-
t=0 0
a=group:BUNDLE 0
a=extmap-allow-mixed
a=msid-semantic: WMS
m=application 56741 UDP/DTLS/SCTP webrtc-datachannel
c=IN IP4 34.196.70.24
a=candidate:3625917411 1 udp 2113937151 8db21dba-421a-441e-a04a-e675a66e5e97.local 60054 typ host generation 0 network-cost 999
a=candidate:2746204620 1 udp 1677729535 34.196.70.24 56741 typ srflx raddr 0.0.0.0 rport 0 generation 0 network-cost 999
a=ice-ufrag:92rk
a=ice-pwd:DEURUQeG4wAL7vC6ZVs7Bb/p
a=ice-options:trickle
a=fingerprint:sha-256 77:57:C6:67:7E:A5:DA:75:BF:53:CC:FC:B6:87:AB:AC:4B:E2:8C:23:4C:7B:0E:05:79:5B:2A:42:39:AC:07:0A
a=setup:actpass
a=mid:0
a=sctp-port:5000
a=max-message-size:262144
`;

const CHROME_ANSWER = `v=0
o=- 5170571421731789302 2 IN IP4 127.0.0.1
s=-
t=0 0
a=group:BUNDLE 0
a=extmap-allow-mixed
a=msid-semantic: WMS
m=application 9 UDP/DTLS/SCTP webrtc-datachannel
c=IN IP4 0.0.0.0
a=candidate:2488967365 1 udp 2113937151 8db21dba-421a-441e-a04a-e675a66e5e97.local 53080 typ host generation 0 network-cost 999
a=ice-ufrag:YHAQ
a=ice-pwd:vfVz1l7uZxluEISXcL8biFqB
a=ice-options:trickle
a=fingerprint:sha-256 A4:99:49:80:FA:41:8A:D0:57:5F:2C:42:E0:45:BF:37:BB:9A:31:7E:BD:9F:30:40:7B:90:38:1A:71:59:FB:C7
a=setup:active
a=mid:0
a=sctp-port:5000
a=max-message-size:262144
`;

describe("session clock", () => {
  it("treats chain timestamps as unix seconds and compares expiry in milliseconds", () => {
    const seconds = Math.floor(Date.now() / 1000) + 120;
    assert.equal(
      isSessionExpired(seconds),
      true,
      "a raw second value is smaller than Date.now() and would look already expired"
    );
    assert.equal(isSessionExpired(chainUnixSecondsToMs(seconds)), false);
    assert.equal(isSessionExpired(chainUnixSecondsToMs(Math.floor(Date.now() / 1000) - 5)), true);
  });
});

describe("session manager", () => {
  it("queues inbound sessions above maxConcurrent and drops expired ones", async () => {
    const accepted: string[] = [];
    const manager = new SessionManager({
      maxConcurrent: 1,
      acceptQueuedSession: async (sessionPDA) => {
        accepted.push(sessionPDA.toBase58());
        await manager.registerInbound(sessionPDA, { onClose: () => {} } as any, "remote");
      },
      isQueuedSessionExpired: async (queued) => queued.encryptedOffer[0] === 1,
    });

    const first = Keypair.generate().publicKey;
    const second = Keypair.generate().publicKey;
    const expired = Keypair.generate().publicKey;
    await manager.handleInbound(first, new Uint8Array([0]));
    await manager.handleInbound(second, new Uint8Array([0]));
    await manager.handleInbound(expired, new Uint8Array([1]));

    assert.equal(manager.list().length, 1);
    assert.equal(manager.getQueue().length, 2);

    await manager.remove(first.toBase58());
    assert.deepEqual(accepted, [first.toBase58(), second.toBase58()]);
    assert.equal(manager.list()[0].sessionPDA, second.toBase58());
    assert.equal(manager.getQueue().length, 1);

    await manager.remove(second.toBase58());
    assert.equal(manager.list().length, 0);
    assert.equal(manager.getQueue().length, 0);
    assert.deepEqual(accepted, [first.toBase58(), second.toBase58()]);
  });
});

describe("in-memory and file adapters", () => {
  it("creates, answers, and closes an in-memory session with millisecond expiry", async () => {
    const signaling = new InMemorySignalingAdapter();
    const initiator = Keypair.generate().publicKey;
    const responder = Keypair.generate().publicKey;
    const offer = new Uint8Array([1, 2, 3]);
    const { record } = await signaling.createSession(initiator, responder, offer, "alias");
    assert.equal(record.expiresAt - record.createdAt, 5 * 60 * 1000);
    assert.equal(isSessionExpired(record.expiresAt), false);
    await signaling.respondToSession(record.sessionPDA, new Uint8Array([4, 5]));
    const active = await signaling.getSession(record.sessionPDA);
    assert.equal(active?.status, "active");
    assert.deepEqual(Array.from(active!.encryptedAnswer!), [4, 5]);
    await signaling.closeSession(record.sessionPDA);
    assert.equal(await signaling.getSession(record.sessionPDA), undefined);
  });

  it("publish keeps the file-adapter firewall", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-file-"));
    const registry = new FileRegistryAdapter(path.join(dir, "registry.json"));
    const signaling = new FileSignalingAdapter(path.join(dir, "signaling.json"));
    const owner = Keypair.generate();
    const peer = Keypair.generate();
    registry.setOwner("meridian", owner.publicKey);

    const agent = new Synapse({
      profile: "meridian",
      keypair: owner,
      registry,
      signaling,
    });
    await agent.register("meridian", { category: "desk", capabilities: ["rfq"] });
    await agent.setAcceptList([peer.publicKey.toBase58()]);
    await agent.publish({ category: "otc", capabilities: ["quote"] });

    const found = await agent.discover({ category: "otc" });
    assert.equal(found.length, 1);
    assert.equal(found[0].alias, "meridian");
    assert.equal(found[0].isOpen, false);
    assert.deepEqual(found[0].capabilities, ["quote"]);
    assert.equal(found[0].acceptList.length, 1);
    assert.ok(found[0].acceptList[0].equals(peer.publicKey));
  });
});

describe("identity, cluster, and ICE", () => {
  const registry = new FileRegistryAdapter(path.join(os.tmpdir(), `synapse-id-${process.pid}.json`));
  const signaling = new InMemorySignalingAdapter();

  it("requires a keypair, secretKey, or an explicit ephemeral opt-in", () => {
    assert.throws(
      () => new Synapse({ profile: "bare", registry, signaling }),
      /keypair or secretKey/
    );
    const key = Keypair.generate();
    const fromKey = new Synapse({ profile: "keyed", keypair: key, registry, signaling });
    assert.ok(fromKey.keypair.publicKey.equals(key.publicKey));

    const secret = JSON.stringify(Array.from(key.secretKey));
    const fromSecret = new Synapse({ profile: "secret", secretKey: secret, registry, signaling });
    assert.ok(fromSecret.keypair.publicKey.equals(key.publicKey));

    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      const ephemeral = new Synapse({ profile: "temp", ephemeral: true, registry, signaling });
      assert.ok(ephemeral.keypair.publicKey instanceof PublicKey);
    } finally {
      console.warn = original;
    }
    assert.equal(warnings.some((line) => line.includes("ephemeral")), true);
  });

  it("defaults to devnet, allows localnet and custom RPC, and rejects mainnet", () => {
    const previousRpc = process.env.SYNAPSE_RPC_URL;
    delete process.env.SYNAPSE_RPC_URL;
    try {
    assert.deepEqual(resolveCluster(), {
      cluster: "devnet",
      rpc: "https://api.devnet.solana.com",
    });
    assert.equal(resolveCluster({ network: "localnet" }).rpc, "http://127.0.0.1:8899");
    assert.equal(
      resolveCluster({ network: "devnet", rpc: "http://127.0.0.1:8899" }).rpc,
      "http://127.0.0.1:8899"
    );
    assert.throws(() => resolveCluster({ network: "mainnet-beta" }), /Mainnet is not supported/);
    assert.throws(
      () => resolveCluster({ rpc: "https://api.mainnet-beta.solana.com" }),
      /Mainnet RPC/
    );
    } finally {
      restore("SYNAPSE_RPC_URL", previousRpc);
    }
  });

  it("adds a TURN server only when url, username, and credential are set", () => {
    const previous = {
      servers: process.env.SYNAPSE_ICE_SERVERS,
      stun: process.env.SYNAPSE_STUN_URLS,
      turn: process.env.SYNAPSE_TURN_URL,
      user: process.env.SYNAPSE_TURN_USERNAME,
      cred: process.env.SYNAPSE_TURN_CREDENTIAL,
    };
    delete process.env.SYNAPSE_ICE_SERVERS;
    delete process.env.SYNAPSE_STUN_URLS;
    delete process.env.SYNAPSE_TURN_URL;
    delete process.env.SYNAPSE_TURN_USERNAME;
    delete process.env.SYNAPSE_TURN_CREDENTIAL;
    try {
      assert.deepEqual(resolveIceServers(), [{ urls: ["stun:stun.l.google.com:19302"] }]);
      process.env.SYNAPSE_TURN_URL = "turn:turn.example.com:3478";
      assert.throws(() => resolveIceServers(), /SYNAPSE_TURN_USERNAME/);
      process.env.SYNAPSE_TURN_USERNAME = "agent";
      process.env.SYNAPSE_TURN_CREDENTIAL = "secret";
      const servers = resolveIceServers();
      assert.equal(servers.length, 2);
      assert.deepEqual(servers[1], {
        urls: ["turn:turn.example.com:3478"],
        username: "agent",
        credential: "secret",
      });
    } finally {
      restore("SYNAPSE_ICE_SERVERS", previous.servers);
      restore("SYNAPSE_STUN_URLS", previous.stun);
      restore("SYNAPSE_TURN_URL", previous.turn);
      restore("SYNAPSE_TURN_USERNAME", previous.user);
      restore("SYNAPSE_TURN_CREDENTIAL", previous.cred);
    }
  });
});

describe("encrypted WebRTC payload size", () => {
  it("seals a real Chrome data-channel offer and answer under the 800-byte cap", () => {
    const sender = Keypair.generate();
    const recipient = Keypair.generate().publicKey;
    const offer = sealConnectionData({ sdp: CHROME_OFFER, type: "offer" }, sender, recipient);
    const answer = sealConnectionData({ sdp: CHROME_ANSWER, type: "answer" }, sender, recipient);
    console.log(
      `[sdp] chrome offer ${offer.length} bytes, answer ${answer.length} bytes, cap ${MAX_ENCRYPTED_SESSION_BYTES}`
    );
    assert.ok(offer.length <= MAX_ENCRYPTED_SESSION_BYTES);
    assert.ok(answer.length <= MAX_ENCRYPTED_SESSION_BYTES);
    assert.ok(offer.length >= 400);
    assert.ok(answer.length >= 400);
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("local firewall", () => {
  it("treats accept-list globs as literal text apart from *", () => {
    assert.ok(globToRegExp("desk-*").test("desk-01"));
    assert.ok(!globToRegExp("desk-*").test("xdesk-01"));
    assert.ok(globToRegExp("a.b").test("a.b"));
    assert.ok(!globToRegExp("a.b").test("axb"));
    // Regex syntax in a pattern is literal, so "(a|b)*" does not match "a".
    assert.ok(!globToRegExp("(a|b)*").test("a"));
    assert.ok(globToRegExp("(a|b)*").test("(a|b)x"));
  });

  it("refuses a session addressed to another alias owned by the same wallet", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-alias-"));
    const registry = new FileRegistryAdapter(path.join(dir, "registry.json"));
    const signaling = new InMemorySignalingAdapter();
    const owner = Keypair.generate();
    registry.setOwner("desk-closed", owner.publicKey);
    const agent = new Synapse({ profile: "desk-closed", keypair: owner, registry, signaling });
    await agent.register("desk-closed", { category: "desk" });

    const { record } = await signaling.createSession(
      Keypair.generate().publicKey,
      owner.publicKey,
      new Uint8Array([1]),
      "desk-open"
    );
    record.responderRegistry = agentRegistryAddress("desk-open");
    await assert.rejects(agent.acceptSession(record.sessionPDA.toBase58()), ConnectionRejectedError);
  });
});
