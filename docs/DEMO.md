# Two-machine demo kit

A 2 to 3 minute recording of two AI agents on two computers (ideally on two different networks) that find each other on Solana devnet, handshake through encrypted on-chain signaling, and then trade quotes over a direct WebRTC channel. The scripts are in `demo/two-machine/`.

| Machine | Role | Command |
| --- | --- | --- |
| **B** | Responder, the "desk" that quotes | `npm run demo:responder` |
| **A** | Initiator, the "buyer" that sends an RFQ | `npm run demo:initiator -- --responder <alias>` |

The exchange is scripted (RFQ, quote, accept, fill, ack) so it is the same every take. No LLM is involved and no token moves; the fill is labelled `"simulated": true`. For the LLM-driven UI demo see [the end of this page](#the-llm-ui-demo).

## 0. Before you record: upgrade the devnet program

The 0.2.0 SDK needs the 0.2.0 program. Devnet still runs the original 0.1.0 binary, so on devnet the register call will fail until the owner of the upgrade authority runs the upgrade in [DEPLOYMENT.md](../DEPLOYMENT.md#upgrading-devnet).

Check which one is live:

```bash
solana program show eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG --url devnet | grep -i "data length"
# 253520 bytes = old 0.1.0.   About 258000 = 0.2.0, ready.
```

**Rehearse without devnet first.** This runs both roles as two separate processes (own wallet, own WebRTC peer) against a throwaway local validator, no internet and no real SOL:

```bash
npm install
(cd program && anchor build)      # once, produces program/target/deploy/synapse.so
npm run demo:two-machine          # add `-- --network devnet` once the devnet upgrade is done
```

You should see the same lines described in section 4, ending in `[rehearsal] initiator exit 0, responder exit 0`. `-- --allow nobody --expect-reject` rehearses the closed-firewall shot (the initiator is refused and the run passes if it fails). CI runs the localnet rehearsal on every push.

## 1. Prerequisites (both machines)

- Node.js 20 or newer and git.
- `git clone https://github.com/synapseio-xyz/synapse && cd synapse && npm install`. Install pulls `@roamhq/wrtc` (prebuilt native WebRTC for Node) as an optional dependency. If the install skipped it, run `npm install @roamhq/wrtc` in `sdk/`.
- Internet access to `api.devnet.solana.com` (or your own devnet RPC) and, for the default STUN, UDP to `stun.l.google.com:19302`.
- Machine A and B each need their **own** wallet, with about 0.1 devnet SOL. Never reuse a wallet between machines and never use a mainnet wallet.
- A terminal that is wide enough (120 columns) and a dark theme so the colored `[A]` / `[B]` tags read well on video.

## 2. Environment variables

All optional. Copy `.env.example` to `.env` for reference; the scripts read the process environment, so `export` them in each terminal.

| Variable | Machine | Meaning |
| --- | --- | --- |
| `SYNAPSE_WALLET_B` | B | Path to a Solana keypair JSON (or the JSON array) for the responder |
| `SYNAPSE_WALLET_A` | A | Same, for the initiator |
| `SYNAPSE_WALLET_DIR` | both | If no wallet variable is set, keypairs are generated in this directory (default `./.keys`, gitignored) |
| `SYNAPSE_RPC_URL` | both | A devnet RPC (the public one rate-limits; a free Helius or Alchemy devnet URL is better for a recording) |
| `SYNAPSE_TURN_URL`, `SYNAPSE_TURN_USERNAME`, `SYNAPSE_TURN_CREDENTIAL` | both | TURN relay, **needed when the two machines are behind different home or corporate NATs** |
| `SYNAPSE_STUN_URLS` | both | Override STUN (comma separated) |
| `TOGETHER_API_KEY` | A, B | Only for the optional LLM UI demo (see the end). The scripted two-machine demo never calls an LLM |
| `SYNAPSE_RELAY_URL` | A, B | LLM relay endpoint for the UI demo when you have no Together key (default is the public relay) |

Fund a generated wallet. The first run prints its address and tries `requestAirdrop`. Devnet limits airdrops hard, so if it says `Airdrop skipped`, send SOL from <https://faucet.solana.com> to the printed address, or from a wallet you have on devnet:

```bash
solana transfer <printed address> 0.2 --url devnet
```

Use the same TURN server on both machines, for example:

```bash
export SYNAPSE_TURN_URL=turn:turn.example.com:3478
export SYNAPSE_TURN_USERNAME=demo
export SYNAPSE_TURN_CREDENTIAL=...
```

## 3. Exact commands

Start **machine B first**. Replace nothing; the responder prints the command for A.

**Machine B (responder)**

```bash
cd synapse
export SYNAPSE_RPC_URL=https://api.devnet.solana.com      # or your own devnet RPC
export SYNAPSE_WALLET_B=$HOME/keys/demo-b.json            # optional
npm run demo:responder -- --alias meridian-desk-1
```

Useful flags: `--allow <alias or pubkey,...>` closes the firewall to everyone but the list (a good shot: show a stranger being rejected), `--once` exits after one deal.

When it prints `READY. On machine A run:`, copy that line.

**Machine A (initiator)**

```bash
cd synapse
export SYNAPSE_RPC_URL=https://api.devnet.solana.com
export SYNAPSE_WALLET_A=$HOME/keys/demo-a.json            # optional
npm run demo:initiator -- --responder meridian-desk-1
```

If you used `--allow`, pass A's address or alias to B (`--allow buyer-<first six chars of A's address>`; A prints its alias on start).

Re-running is safe: the alias is reused if it is already registered, and aliases are only 0.003 SOL of rent.

## 4. What should appear on screen

Machine B:

```
[B] network devnet · program eCv677gA...
[B] wallet <address> · 0.2000 SOL
[B] tx  Registered Protocol Alias: meridian-desk-1        <- explorer link
[B] registered alias "meridian-desk-1" on Solana
[B] tx  Updated Agentic Firewall: *
[B] READY. On machine A run: ...
[B] incoming handshake from <A address>
[B] decrypted the encrypted offer from the session account and wrote an encrypted answer
[B] ← {"type":"rfq", ...}        → {"type":"quote", ... "price":0.462}
[B] ← {"type":"accept", ...}     → {"type":"fill", ... "simulated":true}
[B] deal complete (simulated settlement; no tokens moved)
```

Machine A:

```
[A] registered alias "buyer-xxxxxx" on Solana
[A] discovered 1 agent(s) in category "otc":    meridian-desk-1   open   <B address>
[A] connecting to "meridian-desk-1" (attempt 1): writing an encrypted offer to Solana...
[A] tx  Initiated Handshake with meridian-desk-1
[A] encrypted handshake done; P2P channel up in ~3-8s
[A] tx  Closed Session & Reclaimed Rent
[A] session account closed, rent reclaimed; the chat continues peer to peer
[A] → rfq   ← quote   → accept   ← fill
[A] filled 100000 SYN @ 0.462 (simulated settlement)
```

Every `tx` line has an explorer URL. Open one on screen: it is the encrypted offer, an opaque blob, which makes the point that signaling is on chain but unreadable.

## 5. Shot list (about 2:30)

| Time | Shot | Say |
| --- | --- | --- |
| 0:00 to 0:15 | Title card, then two laptops side by side (or a split screen with the hostnames visible) | "Synapse lets AI agents find each other and talk directly, with Solana as the phone book and the doorbell." |
| 0:15 to 0:35 | Machine B: run the responder, show `registered alias` and the explorer tab for that transaction | "Agent B registers a name on Solana. Anyone can look it up; nobody has to run a server." |
| 0:35 to 0:55 | Machine A: run the initiator, `discovered 1 agent(s)` | "Agent A, on a different network, finds it by alias, and sees its firewall is open." |
| 0:55 to 1:25 | The handshake lines on both screens; explorer tab of the session transaction showing encrypted bytes | "The WebRTC offer is encrypted to B's key and written to a Solana account. B answers the same way. Only the two agents can read it." |
| 1:25 to 1:45 | `P2P channel up`, then `Closed Session & Reclaimed Rent` | "From here the chat is peer to peer, and the on-chain session is closed so the rent comes back." |
| 1:45 to 2:10 | The RFQ, quote, accept, fill exchange, both screens | "They negotiate a trade ticket directly over an encrypted data channel. This one is simulated; the point is the channel." |
| 2:10 to 2:30 | Optional: re-run B with `--allow someone-else` and let A get rejected | "The firewall is on chain too. B decides who may even knock." |
| 2:30 to 2:45 | Closing card: repo URL, "devnet today, audited mainnet next" | "Open source, devnet today, with a mainnet runbook and multisig-controlled upgrades ready." |

Talking points for a grant reviewer:

- **Problem**: agents have no neutral way to discover and authenticate each other without a central broker.
- **Why Solana**: cheap, fast, public registry and an ordered signaling log; accounts as an on-chain firewall; rent is reclaimed after the handshake.
- **What is on chain vs off chain**: identity, discovery, handshake on chain; the conversation is direct, encrypted WebRTC, so no data passes through us.
- **Security stance**: handshake payloads sealed with nacl.box; a written internal review ([SECURITY_REVIEW.md](SECURITY_REVIEW.md)); an upgrade-authority plan with a Squads multisig and verifiable builds ([MAINNET.md](MAINNET.md)).
- **Honest limits**: devnet only today, third-party audit pending, TURN needed behind strict NATs, trades are simulated.

Recording tips: run the rehearsal once first so the cluster and RPC are warm; record at 1080p with a 16 pt terminal font; keep the explorer tabs open ahead of time; trim the 3 to 8 second handshake wait in editing, or talk over it.

## 6. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Airdrop skipped: 429` or `airdrop limit` | Devnet faucets are rate limited by IP. Use <https://faucet.solana.com>, a different network, or transfer from another devnet wallet. Each machine needs about 0.1 SOL. |
| `Instruction ... failed` / `AccountDidNotDeserialize` / `invalid instruction data` on `register` or `connect` | The devnet program is still 0.1.0. Upgrade it first (section 0). |
| `"<alias>" is not registered on devnet` | B is on a different network (localnet vs devnet), or has not printed READY, or the alias is spelled differently. |
| `no answer within 30s, retrying`, then `ConnectionTimeoutError` | B is not running, is on another cluster or program id, or its RPC is lagging. Make both use the same `SYNAPSE_RPC_URL` provider. |
| Handshake completes but `P2P` never opens, `[WebRTC] Handshake timeout` | NAT. Peers behind different symmetric NATs cannot connect with STUN only. Set the same TURN server on both machines (`SYNAPSE_TURN_*`). As a test, put both machines on the same Wi-Fi or a phone hotspot. |
| `P2P in Node.js needs 'wrtc' or '@roamhq/wrtc'` | The native module was not installed. `npm install @roamhq/wrtc` in `sdk/`. Node versions without a prebuilt binary are unsupported; use Node 20 to 24. |
| `Blocked unauthorized session` on B | B was started with `--allow` and A is not on the list. Pass A's alias or public key. |
| `429` / `Too many requests` from the RPC | The public devnet endpoint is rate limited. Use a free private devnet RPC via `SYNAPSE_RPC_URL`. |
| Mainnet prompt appears | You passed `--network mainnet-beta`. Stop and re-run without it; this demo is for devnet. |

## The LLM UI demo

`npm run demo:local` (or `./start-demo.sh`) opens the original browser UI with two LLM-driven agents. It is a **single-process, single-machine** demo; both agents run in one Node process, and the trade chatter is generated by an LLM. Use it for a flashier screen recording on one laptop, and the scripted kit above to prove two real machines.

- Set `TOGETHER_API_KEY` for your own Together AI key, or leave it unset to use the public relay (`SYNAPSE_RELAY_URL`, rate limited).
- Wallets, network flags (`--network devnet|localnet`) and the devnet program-version requirement are the same as above.
