# Synapse security review (phase 3)

**This is an internal review, not a third-party audit.** The same team that wrote the phase 1 and phase 2 changes wrote it, with no outside auditor, no formal verification, and no fuzzing. It is a structured read of the code plus tests for each fix. Treat it as a checklist that lowers risk, not as assurance. Get an independent audit before anything holds real value on mainnet.

| | |
| --- | --- |
| Date | 2026-12-10 |
| Base | `phase-2-sdk-integration` @ `a27a7ef` (stacked on `phase-1-hardening` @ `1f1830a`) |
| Branch | `phase-3-audit` |
| Program | `program/programs/synapse/src/lib.rs`, Anchor 0.32.1, id `eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG` |
| Cluster | devnet only. Nothing was deployed during this review. |

## Scope

In scope:

- The on-chain program: all six instructions, both account types, errors and size math.
- How the SDK (`sdk/src/signaling.ts`, `registry.ts`, `index.ts`) and the CLI build accounts and filters for those instructions.
- npm dependencies of the root workspace (`sdk`, `cli`, `demo`, `web`), `program/` (test harness) and `relay/`.
- Upgrade authority and IDL handling.

Out of scope: the WebRTC stack (`simple-peer`, `wrtc`), the LLM relay's prompt handling, the web app's UI, hosting configuration (Render, Fly, Vercel), and the cryptographic libraries themselves (`tweetnacl`, `ed2curve`). They were not reviewed beyond how Synapse calls them.

## Method

1. Went through each instruction and its `#[derive(Accounts)]` struct and checked: who signs; `has_one`, `address` and owner constraints; PDA seeds and bumps; `init` versus `init_if_needed`; `close` and rent destinations; who can expire or close a session; `realloc` payer and zero-init; integer overflow; account size math; replay through the nonce; firewall enforcement; and denial of service, including rent griefing.
2. Compared each SDK and CLI call site with the program's account lists and memcmp offsets.
3. Wrote a localnet test for every on-chain fix before calling it fixed, and checked that one of the new tests (drained responder) fails without its fix.
4. Ran `npm audit` before and after the dependency upgrades, and checked that every upgraded package keeps the API that its callers use.
5. Read the devnet program state with `solana program show`, `solana account` and `getProgramAccounts`. Nothing was written.

Severity is a judgment for a devnet program with no real value at stake. **High**: funds or the access control can be taken or bypassed by anyone. **Medium**: one party can lose rent or bypass a policy under realistic conditions. **Low**: wrong behavior or a limited abuse. **Info**: a design note or residual risk.

## Findings

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| SR-01 | Medium | Per-alias firewall can be bypassed when one wallet owns several aliases | Fixed in `5c9ae0f` (program) and `659fe6f` (SDK) |
| SR-02 | Medium | The responder's answer rent goes to the initiator on close and expire | Fixed in `5c9ae0f`, hardened in `b1572bb` |
| SR-03 | Low | Empty alias and empty offer or answer payloads are accepted | Fixed in `5c9ae0f` |
| SR-04 | Low | CLI looks up the caller's registry at the wrong memcmp offset | Fixed in `41be24e` |
| SR-05 | Low | SDK accept-list globs are turned into a regex without escaping | Fixed in `659fe6f` |
| SR-06 | Low | SDK session nonce is `Date.now()`, which collides for parallel connects | Fixed in `5c9ae0f` |
| SR-07 | Low | Alias squatting, front-running and lookalike aliases; registries cannot be closed | Accepted |
| SR-08 | Low | Session spam against open agents | Accepted |
| SR-09 | Info | Upgrade authority is a single hot key | Accepted for devnet; documented in `DEPLOYMENT.md` |
| SR-10 | Info | Firewall is only checked when a session is created | Accepted |
| SR-11 | Info | Permissionless expiry can race an initiator reading a late answer | Accepted |
| SR-12 | Info | Session metadata is public | Accepted |
| SR-13 | Info | SDK registry calls assume one alias per wallet; `discover()` scans every registry | Accepted |
| SR-14 | Info | `SessionStatus::Closed` is never written | Accepted |
| SR-15 | Info | Legacy devnet session accounts | Documented in `DEPLOYMENT.md` |

### SR-01 (Medium): per-alias firewall bypass for multi-alias wallets. Fixed.

`create_session` checks the firewall of the registry the initiator names (`responder_alias`) and that `responder == responder_registry.owner`. The session stored only `responder`, a wallet. If wallet X owns an open alias `desk-public` and a closed alias `desk-private`, an initiator who is not on `desk-private`'s accept list can open a session through `desk-public`. X's listener for `desk-private` sees a session addressed to X and cannot tell which policy admitted it.

Fix: `Session` records `responder_registry`, the registry whose firewall passed. It is appended last so the `initiator` (offset 8) and `responder` (offset 40) memcmp filters do not move. The SDK exposes `SessionRecord.responderRegistry`, and `acceptSession` refuses a session addressed to another alias than the one the instance registered. Test: "binds a session to the registry whose firewall admitted it", plus the SDK unit test "refuses a session addressed to another alias owned by the same wallet".

### SR-02 (Medium): answer rent forfeited to the initiator. Fixed.

`respond_session` reallocates the session and the responder pays for the added bytes (about 0.0035 SOL for a 494-byte sealed answer). `close_session` and `expire_session` used `close = initiator`, so the initiator collected the responder's deposit. An initiator who opens many sessions to an auto-answering agent drains that agent a little on every handshake.

Fix: both instructions take the responder account (`has_one = responder` on close, `address = session.responder` on expire) and move the answer's share of the rent to it before Anchor closes the account. The share is `rent(size with answer) − rent(size without answer)`, capped at the account balance.

Two edge cases came up while fixing this. Both are handled in `b1572bb`:

- If the responder empties its wallet after answering, crediting it less than the rent-exempt minimum makes the runtime reject the transaction ("insufficient funds for rent"). That would let a responder block every close and expire for good. The refund is skipped in that case and the initiator keeps everything. The test "still closes when the responder emptied its wallet after answering" fails without this guard.
- Sessions created by the 0.1.0 program are fixed 4008-byte slabs that the initiator paid for in full. The refund only applies when the account is exactly the size this program's `realloc` produces, so legacy slabs return all their rent to the initiator. The suite loads a synthetic legacy slab into the test validator to check this.

Tests: "returns the answer rent to the responder and the rest to the initiator on close", "splits rent the same way when anyone expires an answered session", and the two above.

### SR-03 (Low): empty alias and payloads. Fixed.

`register_agent` accepted `""` (the PDA `["agent", ""]`), and `create_session` and `respond_session` accepted empty ciphertext, which can never be a valid `nacl.box`. New errors `AliasEmpty` (6012) and `PayloadEmpty` (6013) are appended, so existing error numbers do not change. Test: "rejects an empty alias and empty offer or answer payloads".

### SR-04 (Low): CLI memcmp offset. Fixed.

`AgentRegistry.owner` is the first field, at offset 8. `cli/src/profiles.ts`, `publish.ts` and `set-accept.ts` filtered at `8 + 4 + 32`, inside the alias string, so `synapse profiles`, `publish` and `set-accept` did not find the caller's alias. This was already wrong in upstream `a06b384`. It is a correctness bug, not an exploit; a lookup by the wrong bytes could in theory match another agent's alias text.

### SR-05 (Low): accept-list glob to regex. Fixed.

The SDK's local firewall built `new RegExp("^" + pattern.replace(".", "\\.").replace("*", ".*") + "$")`. Other regex syntax in a pattern (`+`, `(`, `|`, `[`) stayed live, so a pattern could match more aliases than intended, or throw. `globToRegExp` now escapes everything except `*`. Unit test: "treats accept-list globs as literal text apart from *".

### SR-06 (Low): predictable, colliding nonce. Fixed.

Two `connect()` calls from one initiator to one responder in the same millisecond derived the same session PDA, so the second `init` failed. It is not a security issue because the PDA includes the initiator, who must sign. The SDK now uses a random u64 (`nacl.randomBytes(8)`).

### SR-07 (Low): alias squatting and lookalikes. Accepted.

Aliases are first come, first served. Anyone can register `desk-1` before its "real" owner, front-run a visible registration, or register lookalikes such as `desk-l`. Registries cannot be closed or transferred, so their rent (a few thousandths of a SOL each) stays locked. On-chain naming without an authority cannot prevent squatting. The mitigation is that clients should pin the owner pubkey of an alias they trust, not just its spelling. A `close_agent` instruction would also free the alias for anyone to take, which brings its own impersonation risk, so it was left out of a light audit.

### SR-08 (Low): session spam. Accepted.

Anyone can open sessions to an agent whose registry is open. The rent is refundable, so the attacker's real cost is only fees, while the responder's listener has to decode each one. Mitigations: TTL of 300 seconds at most, permissionless `expire_session`, the SDK's `maxConcurrent` queue that drops expired sessions, and closing the registry (`is_open = false` with an accept list). A per-initiator rate limit on chain would need extra state and was not added.

### SR-09 (Info): single-key upgrade authority. Accepted for devnet.

`29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi` is a plain system wallet and can replace the program at any time. That is normal for a devnet prototype, but it is the largest trust assumption in the system. `DEPLOYMENT.md` documents the procedure and recommends a Squads multisig plus verifiable builds before mainnet, and possibly `--final` later. The authority was not changed.

### SR-10 (Info): firewall only at create. Accepted.

Removing an initiator from the accept list does not revoke its pending sessions, and `respond_session` does not re-check the list. Answering is the responder's own choice, and the SDK re-checks its local accept list before it answers.

### SR-11 (Info): expiry race. Accepted.

After `expires_at`, anyone can expire a session, including an active one whose answer the initiator has not read yet. `respond_session` already refuses expired sessions, so a late answer can only arrive a few seconds before expiry. The SDK waits 30 seconds for an answer against a 300-second TTL.

### SR-12 (Info): public metadata. Accepted.

Offers and answers are sealed with `nacl.box` from the parties' ed25519 keys converted to curve25519, and the initiator is a signer, so the responder decrypts with the right sender key. Who talks to whom, when, and the ciphertext sizes are still public on chain.

### SR-13 (Info): SDK multi-alias assumptions and discovery cost. Accepted.

`SolanaRegistryAdapter.configure` updates the first registry the wallet owns, and `discover()` fetches every registry with an unfiltered `getProgramAccounts`. That is fine at devnet scale. A wallet that serves several aliases should use one SDK instance per alias (see SR-01), and discovery should move to memcmp filters or an indexer as the registry grows.

### SR-14 (Info): unused `Closed` status. Accepted.

Closing deletes the account, so `SessionStatus::Closed` is never stored. The variant stays so the IDL enum does not change.

### SR-15 (Info): legacy devnet accounts. Documented.

On 2026-12-10 the devnet program owned 17 registries, 46 sessions in the 0.1.0 layout (4008 bytes, all expired) and 11 older 508-byte sessions. After the upgrade, the 46 can be expired and refund their initiators in full. The 11 cannot be decoded by any version and their rent (about 0.05 devnet SOL) stays locked.

## Checks with no finding

- **Signers.** Every state change is signed by the party that pays or owns: `owner` for register and configure, `initiator` for create and close, `responder` for respond. `expire_session` is permissionless on purpose and only after `expires_at`.
- **Ownership and type.** All program accounts are `Account<T>`, so Anchor checks the program owner and the 8-byte discriminator, which rules out type confusion between `AgentRegistry` and `Session`. `UncheckedAccount`s are pinned by `address =` or `has_one`.
- **PDAs.** Registry seeds are `["agent", alias]`, and `create_session` re-derives them from `responder_alias` with the stored bump. Session seeds are `["session", initiator, responder, nonce]` with the canonical bump from `init`. Later instructions do not need seeds because only this program can create accounts with that discriminator.
- **Init and replay.** `init`, never `init_if_needed`, so an existing alias or session cannot be re-initialized. A nonce can only be reused by the same initiator signer after the session is closed. Nobody else can replay a stored offer, because the initiator must sign.
- **Close.** `close = initiator`, with the answer share sent to the responder first. Anchor 0.32 zeroes the data and hands the account to the system program, so a closed session cannot be revived in the same transaction.
- **Realloc.** `configure_agent` and `respond_session` use `realloc::payer` set to the signer and `realloc::zero = true`. When an account shrinks, Anchor refunds the excess to the payer (tested on the registry).
- **Arithmetic.** `overflow-checks = true` in the release profile, `checked_add` for `expires_at`, and checked lamport math in the refund. All sizes are bounded by the 32, 8 and 16 item caps and the 800-byte ciphertext cap.
- **Size math.** `AgentRegistry::size` and `Session::space` match Borsh (`cargo test --lib`, now run in CI) and the on-chain account lengths (localnet tests).
- **CPI.** The program makes no CPIs other than Anchor's system-program transfers for `init` and `realloc`, and `system_program` is typed `Program<System>`.

## Dependencies

`npm audit` counts, before (base `a27a7ef`) and after this branch:

| Package root | Before | After |
| --- | --- | --- |
| `/` (sdk, cli, demo, web) | 9 (5 moderate, 4 high) | 3 moderate |
| `program/` (test harness) | 16 (1 low, 6 moderate, 9 high) | 6 moderate |
| `relay/` | 4 (1 moderate, 2 high, 1 critical) | 0 |

Upgrades (`2fef0ff`, `71bcb70`, `e75173c`):

- `openai` ^4 → ^6.49.0 in `demo/` and `relay/`. This drops the vulnerable zod 3 chain. openai 7 needs Node 22, and the Docker image stays on Node 20 for the `wrtc` prebuilt binaries. Only `chat.completions.create` is used, and it type-checks unchanged.
- `zod` ^3.24 → ^4.6.7 in `web/`. `web/src` does not import zod directly; `@hookform/resolvers` 5 supports zod 4.
- npm `overrides`: `toml` ^5.0.1 (Anchor's `workspace.ts` only calls `toml.parse` on `Anchor.toml`, which was checked) and `jayson > uuid` ^11.1.1 (jayson calls `require('uuid').v4`, which is still CommonJS in 11).
- `relay/`: `express` ^4.22.3 (patched `qs`, `body-parser`) via `npm audit fix`.
- `program/`: `mocha` ^12.0.3 without `ts-mocha`, which does not support mocha 12. Tests run through `ts-node/register` and are now type-checked.

`@coral-xyz/anchor` 0.32.1 is the newest release, and `@solana/web3.js` 1.99.0 is the newest 1.x, so neither could be upgraded within scope. Migrating to `@solana/kit` was out of scope.

Still open, accepted:

- **`stream-json` ≤ 3.5.0** (moderate; it also counts `jayson` and `@solana/web3.js` as the chain). It comes in through `@solana/web3.js` 1.99.0 → `jayson` 4.3.0. web3.js only loads `jayson/lib/client/browser`, which never requires `stream-json`; only jayson's server utilities do. The fixed `stream-json` 3.9 changes its export paths and needs `jayson` 5, which web3.js 1.x does not accept. `npm audit fix` would clear it only by downgrading web3.js to 1.98.4, which was rejected.
- **`glob` and `minimatch` via `mocha` 12** (moderate, `program/` dev dependencies only). They run on the repo's own test paths on developer and CI machines. mocha 12.0.3 is the newest release.

## Tests

| Suite | Result |
| --- | --- |
| `anchor test` (localnet, Agave 4.4.2, Anchor CLI 0.32.1) | 18 passing (12 before this branch) |
| `cargo test --lib` (size math) | 3 passed |
| `npm test` (SDK unit tests and localnet handshake) | 10 passed (8 before), and the handshake (register, publish, answer, close) passed |
| `npm run build` (sdk, cli, demo, web) | passes |
| `relay`: `tsc --noEmit` | passes |
| `program/scripts/idl.sh check` | the generated IDL matches `program/idl/` and `sdk/src/` |

## Residual risks

- Nobody outside the team has reviewed this code. Get a third-party audit before mainnet.
- The upgrade authority is a single key (SR-09). Whoever holds it controls the program.
- The 0.2.0 program is **not deployed**. Devnet still runs 0.1.0, which has none of the phase 1 or phase 3 fixes (for example, it lets anyone pick any responder and trusts client timestamps). The holder of the authority has to upgrade it; see `DEPLOYMENT.md`.
- Two committed devnet keypairs are still in git history (see `DEPLOYMENT.md`). Treat them as public.
- Alias squatting, lookalikes and session spam (SR-07, SR-08) are limited by design choices, not prevented.
- The off-chain stack (WebRTC, the relay, the LLM prompts, the web app) was not reviewed.
