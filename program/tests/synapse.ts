import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { Synapse } from "../target/types/synapse";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { assert } from "chai";
import fs from "fs";
import path from "path";

const MAX_PAYLOAD_LEN = 800;
const MAX_ACCEPT_LIST = 16;
const MAX_CAPABILITIES = 8;

describe("synapse", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Synapse as Program<Synapse>;
  const connection = provider.connection;

  const owner = Keypair.generate();
  const responder = Keypair.generate();
  const initiator = Keypair.generate();
  const stranger = Keypair.generate();

  let aliasSeq = 0;
  let nonceSeq = 1000;

  before(async () => {
    for (const kp of [owner, responder, initiator, stranger]) {
      const signature = await connection.requestAirdrop(kp.publicKey, 5 * LAMPORTS_PER_SOL);
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction({
        signature,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      });
    }
    assert.notEqual(
      initiator.publicKey.toBase58(),
      provider.wallet.publicKey.toBase58(),
      "expire rent must land on a wallet that is not the fee payer"
    );
  });

  function nextAlias(prefix: string): string {
    aliasSeq += 1;
    return `${prefix}${aliasSeq}`;
  }

  function nextNonce(): anchor.BN {
    nonceSeq += 1;
    return new anchor.BN(nonceSeq);
  }

  function agentPda(alias: string): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("agent"), Buffer.from(alias)],
      program.programId
    )[0];
  }

  function sessionPda(from: PublicKey, to: PublicKey, nonce: anchor.BN): PublicKey {
    return PublicKey.findProgramAddressSync(
      [
        Buffer.from("session"),
        from.toBuffer(),
        to.toBuffer(),
        nonce.toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    )[0];
  }

  function registryBytes(alias: string, category: string, caps: string[], accept: number): number {
    const capBytes = caps.reduce((sum, cap) => sum + 4 + Buffer.byteLength(cap), 0);
    return (
      32 +
      (4 + Buffer.byteLength(alias)) +
      (4 + Buffer.byteLength(category)) +
      (4 + capBytes) +
      (4 + accept * 32) +
      1 +
      8 +
      1
    );
  }

  function sessionBytes(offerLen: number, answerLen: number | null): number {
    const answer = answerLen === null ? 1 : 1 + 4 + answerLen;
    return 32 + 32 + (4 + offerLen) + answer + 1 + 8 + 8 + 1 + 32;
  }

  async function register(
    signer: Keypair,
    alias: string,
    category = "otc",
    capabilities: string[] = ["rfq"]
  ): Promise<PublicKey> {
    const pda = agentPda(alias);
    await program.methods
      .registerAgent(alias, category, capabilities)
      .accountsPartial({
        agentRegistry: pda,
        owner: signer.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
    return pda;
  }

  async function configure(
    signer: Keypair,
    alias: string,
    acceptList: PublicKey[],
    isOpen: boolean,
    category: string | null = null,
    capabilities: string[] | null = null
  ) {
    const pda = agentPda(alias);
    await program.methods
      .configureAgent(acceptList, isOpen, category, capabilities)
      .accountsPartial({
        agentRegistry: pda,
        owner: signer.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
  }

  async function create(
    signer: Keypair,
    responderKey: PublicKey,
    alias: string,
    nonce: anchor.BN,
    ttl: number,
    offer: Buffer
  ): Promise<PublicKey> {
    const pda = sessionPda(signer.publicKey, responderKey, nonce);
    await program.methods
      .createSession(nonce, ttl, offer, alias)
      .accountsPartial({
        session: pda,
        initiator: signer.publicKey,
        responder: responderKey,
        responderRegistry: agentPda(alias),
        systemProgram: SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
    return pda;
  }

  function errorText(error: unknown): string {
    const err = error as {
      message?: string;
      error?: { errorCode?: { code?: string } };
      logs?: string[];
    };
    return [err?.error?.errorCode?.code, err?.message, ...(err?.logs ?? [])]
      .filter((part) => Boolean(part))
      .join("\n");
  }

  async function expectFailure(action: Promise<unknown>, needle: string) {
    try {
      await action;
    } catch (error) {
      const text = errorText(error);
      assert.include(text.toLowerCase(), needle.toLowerCase(), text);
      return;
    }
    assert.fail(`expected failure containing "${needle}"`);
  }

  function statusOf(status: unknown): string {
    if (typeof status === "string") return status;
    if (status && typeof status === "object") return Object.keys(status)[0];
    return String(status);
  }

  it("registers an agent at the exact account size", async () => {
    const alias = nextAlias("reg");
    const category = "otc";
    const capabilities = ["rfq", "quote"];
    const pda = await register(owner, alias, category, capabilities);
    const account = await program.account.agentRegistry.fetch(pda);
    const info = await connection.getAccountInfo(pda);

    assert.equal(account.alias, alias);
    assert.equal(account.category, category);
    assert.deepEqual(account.capabilities, capabilities);
    assert.equal(account.isOpen, true);
    assert.equal(account.acceptList.length, 0);
    assert.ok(account.owner.equals(owner.publicKey));
    assert.isAbove(account.registeredAt.toNumber(), 0);
    assert.equal(info?.data.length, 8 + registryBytes(alias, category, capabilities, 0));
  });

  it("configures metadata and reallocates the registry both up and down", async () => {
    const alias = nextAlias("cfg");
    const pda = await register(owner, alias, "general", []);
    const before = await connection.getAccountInfo(pda);
    assert.equal(before?.data.length, 8 + registryBytes(alias, "general", [], 0));

    const ownerBeforeGrow = await connection.getBalance(owner.publicKey);
    await configure(owner, alias, [stranger.publicKey, initiator.publicKey], false, "desk", [
      "rfq",
      "settle",
    ]);
    const grown = await program.account.agentRegistry.fetch(pda);
    const grownInfo = await connection.getAccountInfo(pda);
    const ownerAfterGrow = await connection.getBalance(owner.publicKey);

    assert.equal(grown.category, "desk");
    assert.deepEqual(grown.capabilities, ["rfq", "settle"]);
    assert.equal(grown.isOpen, false);
    assert.equal(grown.acceptList.length, 2);
    assert.ok(grown.acceptList[0].equals(stranger.publicKey));
    assert.equal(
      grownInfo?.data.length,
      8 + registryBytes(alias, "desk", ["rfq", "settle"], 2)
    );
    assert.isAbove(grownInfo!.data.length, before!.data.length);
    assert.equal(
      ownerBeforeGrow - ownerAfterGrow,
      grownInfo!.lamports - before!.lamports
    );

    const ownerBeforeShrink = await connection.getBalance(owner.publicKey);
    await configure(owner, alias, [], true, "general", []);
    const shrunkInfo = await connection.getAccountInfo(pda);
    const ownerAfterShrink = await connection.getBalance(owner.publicKey);
    const shrunk = await program.account.agentRegistry.fetch(pda);

    assert.equal(shrunk.category, "general");
    assert.deepEqual(shrunk.capabilities, []);
    assert.equal(shrunk.acceptList.length, 0);
    assert.equal(shrunk.isOpen, true);
    assert.equal(shrunkInfo?.data.length, 8 + registryBytes(alias, "general", [], 0));
    assert.equal(
      ownerAfterShrink - ownerBeforeShrink,
      grownInfo!.lamports - shrunkInfo!.lamports
    );
  });

  it("rejects an accept list and capability set that exceed the caps", async () => {
    const alias = nextAlias("cap");
    await register(owner, alias, "general", []);
    const tooManyKeys = Array.from({ length: MAX_ACCEPT_LIST + 1 }, () => Keypair.generate().publicKey);
    await expectFailure(
      configure(owner, alias, tooManyKeys, false),
      "AcceptListTooLong"
    );
    await expectFailure(
      configure(
        owner,
        alias,
        [],
        true,
        null,
        Array.from({ length: MAX_CAPABILITIES + 1 }, (_, i) => `c${i}`)
      ),
      "TooManyCapabilities"
    );
    await expectFailure(
      configure(owner, alias, [], true, null, ["x".repeat(33)]),
      "CapabilityTooLong"
    );
  });

  it("rejects configure from a wallet that does not own the agent", async () => {
    const alias = nextAlias("own");
    const pda = await register(owner, alias);
    await expectFailure(
      program.methods
        .configureAgent([], true, null, null)
        .accountsPartial({
          agentRegistry: pda,
          owner: stranger.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([stranger])
        .rpc(),
      "ConstraintHasOne"
    );
  });

  it("rejects an initiator that is not on a closed accept list", async () => {
    const alias = nextAlias("fw");
    await register(responder, alias, "desk", ["rfq"]);
    await configure(responder, alias, [stranger.publicKey], false);
    const nonce = nextNonce();
    await expectFailure(
      create(initiator, responder.publicKey, alias, nonce, 300, Buffer.from("offer")),
      "UnauthorizedInitiator"
    );
  });

  it("rejects a create_session whose initiator signer does not match the account", async () => {
    const alias = nextAlias("sig");
    await register(responder, alias);
    const nonce = nextNonce();
    await expectFailure(
      program.methods
        .createSession(nonce, 300, Buffer.from("offer"), alias)
        .accountsPartial({
          session: sessionPda(stranger.publicKey, responder.publicKey, nonce),
          initiator: stranger.publicKey,
          responder: responder.publicKey,
          responderRegistry: agentPda(alias),
          systemProgram: SystemProgram.programId,
        })
        .signers([initiator])
        .rpc(),
      "unknown signer"
    );
  });

  it("rejects a responder pubkey that does not own the alias", async () => {
    const alias = nextAlias("rsp");
    await register(responder, alias);
    const nonce = nextNonce();
    await expectFailure(
      create(initiator, stranger.publicKey, alias, nonce, 300, Buffer.from("offer")),
      "ResponderMismatch"
    );
  });

  it("creates a session from the clock and stores only the offer bytes", async () => {
    const alias = nextAlias("clk");
    await register(responder, alias);
    await configure(responder, alias, [initiator.publicKey], false);
    const nonce = nextNonce();
    const offer = Buffer.from("encrypted-offer");
    const pda = await create(initiator, responder.publicKey, alias, nonce, 300, offer);
    const session = await program.account.session.fetch(pda);
    const info = await connection.getAccountInfo(pda);
    const slot = await connection.getSlot();
    const blockTime = await connection.getBlockTime(slot);

    assert.ok(session.initiator.equals(initiator.publicKey));
    assert.ok(session.responder.equals(responder.publicKey));
    assert.deepEqual(Buffer.from(session.encryptedOffer), offer);
    assert.equal(session.encryptedAnswer, null);
    assert.equal(statusOf(session.status), "pending");
    assert.notEqual(session.createdAt.toNumber(), nonce.toNumber());
    assert.equal(session.expiresAt.toNumber() - session.createdAt.toNumber(), 300);
    if (blockTime !== null) {
      assert.approximately(session.createdAt.toNumber(), blockTime, 30);
    }
    assert.equal(info?.data.length, 8 + sessionBytes(offer.length, null));
  });

  it("rejects a ttl or payload outside the program bounds", async () => {
    const alias = nextAlias("bnd");
    await register(responder, alias);
    await expectFailure(
      create(initiator, responder.publicKey, alias, nextNonce(), 0, Buffer.from("x")),
      "InvalidSessionTtl"
    );
    await expectFailure(
      create(initiator, responder.publicKey, alias, nextNonce(), 301, Buffer.from("x")),
      "InvalidSessionTtl"
    );
    await expectFailure(
      create(
        initiator,
        responder.publicKey,
        alias,
        nextNonce(),
        300,
        Buffer.alloc(MAX_PAYLOAD_LEN + 1)
      ),
      "PayloadTooLarge"
    );
  });

  it("lets the responder write an answer and grows the session account", async () => {
    const alias = nextAlias("ans");
    await register(responder, alias);
    const offer = Buffer.from("offer-bytes");
    const answer = Buffer.from("answer-bytes");
    const pda = await create(initiator, responder.publicKey, alias, nextNonce(), 300, offer);
    const before = await connection.getAccountInfo(pda);

    await expectFailure(
      program.methods
        .respondSession(answer)
        .accountsPartial({
          session: pda,
          responder: initiator.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([initiator])
        .rpc(),
      "ConstraintHasOne"
    );

    await program.methods
      .respondSession(answer)
      .accountsPartial({
        session: pda,
        responder: responder.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([responder])
      .rpc();

    const session = await program.account.session.fetch(pda);
    const after = await connection.getAccountInfo(pda);
    assert.equal(statusOf(session.status), "active");
    assert.deepEqual(Buffer.from(session.encryptedAnswer!), answer);
    assert.equal(after?.data.length, 8 + sessionBytes(offer.length, answer.length));
    assert.isAbove(after!.data.length, before!.data.length);
  });

  it("closes a session and returns the rent to the initiator", async () => {
    const alias = nextAlias("cls");
    await register(responder, alias);
    const pda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      300,
      Buffer.from("close-me")
    );
    const info = await connection.getAccountInfo(pda);
    const rent = info!.lamports;
    const before = await connection.getBalance(initiator.publicKey);

    await expectFailure(
      program.methods
        .closeSession()
        .accountsPartial({
          session: pda,
          initiator: responder.publicKey,
          responder: responder.publicKey,
        })
        .signers([responder])
        .rpc(),
      "ConstraintHasOne"
    );

    await program.methods
      .closeSession()
      .accountsPartial({
        session: pda,
        initiator: initiator.publicKey,
        responder: responder.publicKey,
      })
      .signers([initiator])
      .rpc();

    const after = await connection.getBalance(initiator.publicKey);
    assert.equal(after, before + rent);
    assert.isNull(await connection.getAccountInfo(pda));
  });

  it("expires a session only after the clock passes and returns the rent", async () => {
    const alias = nextAlias("exp");
    await register(responder, alias);
    const longPda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      300,
      Buffer.from("long")
    );
    await expectFailure(
      program.methods
        .expireSession()
        .accountsPartial({
          session: longPda,
          initiator: initiator.publicKey,
          responder: responder.publicKey,
        })
        .rpc(),
      "SessionNotExpired"
    );

    const pda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      1,
      Buffer.from("short")
    );
    const rent = (await connection.getAccountInfo(pda))!.lamports;
    const before = await connection.getBalance(initiator.publicKey);
    const started = Date.now();
    let expired = false;
    let last = "";
    while (Date.now() - started < 30_000) {
      try {
        await program.methods
          .expireSession()
          .accountsPartial({
            session: pda,
            initiator: initiator.publicKey,
            responder: responder.publicKey,
          })
          .rpc();
        expired = true;
        break;
      } catch (error) {
        last = errorText(error);
        if (!last.includes("SessionNotExpired")) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    assert.isTrue(expired, `session did not expire: ${last}`);
    const after = await connection.getBalance(initiator.publicKey);
    assert.equal(after, before + rent);
    assert.isNull(await connection.getAccountInfo(pda));
  });

  async function respond(pda: PublicKey, answer: Buffer) {
    await program.methods
      .respondSession(answer)
      .accountsPartial({
        session: pda,
        responder: responder.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([responder])
      .rpc();
  }

  async function expireWhenDue(pda: PublicKey, responderKey: PublicKey) {
    const started = Date.now();
    let last = "";
    while (Date.now() - started < 30_000) {
      try {
        await program.methods
          .expireSession()
          .accountsPartial({
            session: pda,
            initiator: initiator.publicKey,
            responder: responderKey,
          })
          .rpc();
        return;
      } catch (error) {
        last = errorText(error);
        if (!last.includes("SessionNotExpired")) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    assert.fail(`session did not expire: ${last}`);
  }

  it("rejects an empty alias and empty offer or answer payloads", async () => {
    await expectFailure(register(owner, ""), "AliasEmpty");

    const alias = nextAlias("emp");
    await register(responder, alias);
    await expectFailure(
      create(initiator, responder.publicKey, alias, nextNonce(), 300, Buffer.alloc(0)),
      "PayloadEmpty"
    );
    const pda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      300,
      Buffer.from("offer")
    );
    await expectFailure(respond(pda, Buffer.alloc(0)), "PayloadEmpty");
  });

  it("binds a session to the registry whose firewall admitted it", async () => {
    // One wallet, two aliases: an open one and a closed one.
    const openAlias = nextAlias("opn");
    const closedAlias = nextAlias("shut");
    await register(responder, openAlias);
    await register(responder, closedAlias);
    await configure(responder, closedAlias, [stranger.publicKey], false);

    await expectFailure(
      create(initiator, responder.publicKey, closedAlias, nextNonce(), 300, Buffer.from("o")),
      "UnauthorizedInitiator"
    );
    // The open alias still admits the initiator for the same wallet. The
    // session records which registry it came through, so a listener for the
    // closed alias can refuse it.
    const pda = await create(
      initiator,
      responder.publicKey,
      openAlias,
      nextNonce(),
      300,
      Buffer.from("o")
    );
    const session = await program.account.session.fetch(pda);
    assert.ok(session.responderRegistry.equals(agentPda(openAlias)));
    assert.notOk(session.responderRegistry.equals(agentPda(closedAlias)));
  });

  it("returns the answer rent to the responder and the rest to the initiator on close", async () => {
    const alias = nextAlias("rnt");
    await register(responder, alias);
    const pda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      300,
      Buffer.from("offer-bytes")
    );
    const created = (await connection.getAccountInfo(pda))!.lamports;
    const responderBeforeAnswer = await connection.getBalance(responder.publicKey);
    await respond(pda, Buffer.alloc(400, 7));
    const responded = (await connection.getAccountInfo(pda))!.lamports;
    const answerRent = responderBeforeAnswer - (await connection.getBalance(responder.publicKey));
    assert.equal(answerRent, responded - created);
    assert.isAbove(answerRent, 0);

    await expectFailure(
      program.methods
        .closeSession()
        .accountsPartial({
          session: pda,
          initiator: initiator.publicKey,
          responder: stranger.publicKey,
        })
        .signers([initiator])
        .rpc(),
      "ConstraintHasOne"
    );

    const initiatorBefore = await connection.getBalance(initiator.publicKey);
    const responderBefore = await connection.getBalance(responder.publicKey);
    await program.methods
      .closeSession()
      .accountsPartial({
        session: pda,
        initiator: initiator.publicKey,
        responder: responder.publicKey,
      })
      .signers([initiator])
      .rpc();
    assert.equal(await connection.getBalance(responder.publicKey), responderBefore + answerRent);
    assert.equal(await connection.getBalance(initiator.publicKey), initiatorBefore + created);
    assert.isNull(await connection.getAccountInfo(pda));
  });

  it("splits rent the same way when anyone expires an answered session", async () => {
    const alias = nextAlias("rex");
    await register(responder, alias);
    const pda = await create(
      initiator,
      responder.publicKey,
      alias,
      nextNonce(),
      4,
      Buffer.from("offer")
    );
    const created = (await connection.getAccountInfo(pda))!.lamports;
    await respond(pda, Buffer.from("answer"));
    const answerRent = (await connection.getAccountInfo(pda))!.lamports - created;

    await expectFailure(
      program.methods
        .expireSession()
        .accountsPartial({
          session: pda,
          initiator: initiator.publicKey,
          responder: stranger.publicKey,
        })
        .rpc(),
      "ConstraintAddress"
    );

    const initiatorBefore = await connection.getBalance(initiator.publicKey);
    const responderBefore = await connection.getBalance(responder.publicKey);
    // The provider wallet pays the fee: a third party expires the session.
    await expireWhenDue(pda, responder.publicKey);
    assert.equal(await connection.getBalance(responder.publicKey), responderBefore + answerRent);
    assert.equal(await connection.getBalance(initiator.publicKey), initiatorBefore + created);
    assert.isNull(await connection.getAccountInfo(pda));
  });

  it("still closes when the responder emptied its wallet after answering", async () => {
    const drained = Keypair.generate();
    const signature = await connection.requestAirdrop(drained.publicKey, LAMPORTS_PER_SOL);
    const latest = await connection.getLatestBlockhash();
    await connection.confirmTransaction({ signature, ...latest });

    const alias = nextAlias("drn");
    await register(drained, alias);
    const pda = await create(
      initiator,
      drained.publicKey,
      alias,
      nextNonce(),
      300,
      Buffer.from("offer")
    );
    await program.methods
      .respondSession(Buffer.from("answer"))
      .accountsPartial({
        session: pda,
        responder: drained.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([drained])
      .rpc();

    // Move every lamport out. The provider wallet pays the fee, so the
    // responder account stops existing.
    const balance = await connection.getBalance(drained.publicKey);
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({
        fromPubkey: drained.publicKey,
        toPubkey: provider.wallet.publicKey,
        lamports: balance,
      })
    );
    await provider.sendAndConfirm(tx, [drained]);
    assert.equal(await connection.getBalance(drained.publicKey), 0);

    const lamports = (await connection.getAccountInfo(pda))!.lamports;
    const before = await connection.getBalance(initiator.publicKey);
    await program.methods
      .closeSession()
      .accountsPartial({
        session: pda,
        initiator: initiator.publicKey,
        responder: drained.publicKey,
      })
      .signers([initiator])
      .rpc();
    assert.equal(await connection.getBalance(initiator.publicKey), before + lamports);
    assert.equal(await connection.getBalance(drained.publicKey), 0);
  });

  it("expires a pre-0.2.0 session slab and returns all of its rent to the initiator", async () => {
    const legacy = JSON.parse(
      fs.readFileSync(path.join(__dirname, "fixtures/legacy-session.meta.json"), "utf8")
    );
    const pda = new PublicKey(legacy.session);
    const legacyInitiator = new PublicKey(legacy.initiator);
    const legacyResponder = new PublicKey(legacy.responder);
    const info = await connection.getAccountInfo(pda);
    assert.equal(info?.data.length, 4008);
    const session = await program.account.session.fetch(pda);
    assert.ok(session.initiator.equals(legacyInitiator));
    assert.equal(statusOf(session.status), "active");
    assert.ok(session.responderRegistry.equals(PublicKey.default));

    await program.methods
      .expireSession()
      .accountsPartial({
        session: pda,
        initiator: legacyInitiator,
        responder: legacyResponder,
      })
      .rpc();
    assert.isNull(await connection.getAccountInfo(pda));
    assert.equal(await connection.getBalance(legacyInitiator), info!.lamports);
    assert.equal(await connection.getBalance(legacyResponder), 0);
  });
});
