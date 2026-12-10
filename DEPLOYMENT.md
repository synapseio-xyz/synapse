# Deployment

Synapse in this repository is a **Solana devnet** program plus off-chain WebRTC. `anchor test` runs on a local validator. It does not deploy.

## Program id

```
eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG
```

`declare_id!` in `program/programs/synapse/src/lib.rs` and `[programs.localnet]` / `[programs.devnet]` in `program/Anchor.toml` must stay on that address. `anchor keys sync` rewrites it from `target/deploy/synapse-keypair.json`. Do not run that against a freshly generated keypair.

Checked on devnet (2026-12-08):

| | |
| --- | --- |
| Loader | BPF upgradeable (`BPFLoaderUpgradeab1e11111111111111111111111111`) |
| Program data | `2RTgsjpVCydg6Xb7kUS3AzndEpdwsQu5YWJBjeABHr9h` |
| Upgrade authority | `29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi` |
| Last deployed slot | 461607922 |

The upgrade authority keypair is **not** in this repo. Whoever holds `29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi` is the only signer that can upgrade the devnet program. Keep that key offline, separate from demo wallets, and do not commit it.

Phase 1 changes the `create_session` argument list (a nonce and a TTL instead of a client timestamp), adds `realloc` accounts, and changes how large agent and session accounts are. The binary currently on devnet does not include those changes. An upgrade signed by the authority above is required before the updated SDK can open sessions against devnet. Until then, use localnet.

```bash
# Only the upgrade authority should run this, and only when a devnet upgrade is intended.
cd program
anchor build
anchor deploy --provider.cluster devnet --provider.wallet /path/to/upgrade-authority.json
```

`[provider].cluster` is `Localnet`, so a bare `anchor deploy` or `anchor test` does not target devnet.

## IDL sync

The IDL is frozen in `program/idl/` (canonical) and vendored byte-for-byte in `sdk/src/`. After every program change:

```bash
cd program
anchor build
npm run sync-idl    # target/ -> program/idl/ and sdk/src/
npm run check-idl   # fails on any drift
```

That copies:

- `program/target/idl/synapse.json` → `program/idl/synapse.json` and `sdk/src/idl.json`
- `program/target/types/synapse.ts` → `program/idl/synapse.ts` and `sdk/src/synapse.ts`

Commit them in the same change as the Rust, bump the crate version when the interface changes, and add an entry to [docs/IDL_CHANGELOG.md](docs/IDL_CHANGELOG.md). CI rebuilds the program and fails if the generated IDL or types differ from `program/idl/`, if the SDK copies differ, or if the changelog has no entry for the current version. Do not hand-edit these files.

## Keys

Demo and test identities are local files or environment variables. See `.env.example`.

- `SYNAPSE_WALLET_A` and `SYNAPSE_WALLET_B` are a path to a Solana keypair JSON file, or the JSON array itself.
- If neither is set, `demo/shared/wallet.ts` writes a new keypair under `.keys/` (gitignored) and requests a devnet airdrop.
- Anchor's localnet provider wallet is `dev-wallet.json` at the repo root (gitignored). `anchor test` mints to it. Create it with `solana-keygen new --no-bip39-passphrase -o dev-wallet.json`.
- `.gitignore` ignores `*wallet*.json`, `*keypair*.json`, and `.keys/`. The npm `files` list for `@synapse-io/demo` does not ship keypairs.

### Retired keypairs still in git history

These devnet keypairs were committed at the repo root and under `demo/`, and the demo package published them. They were removed from the tree. **History still contains the secret keys.** This branch does not rewrite history and does not move the funds.

Sweep or abandon them, then stop using them:

| File | Address | Devnet balance on 2026-12-08 |
| --- | --- | --- |
| `dev-wallet-a.json` (also `demo/dev-wallet-a.json`) | `ZtLFmVzQWYCDUvdjVXgF8QYjTJFE81GqTyvQ8p1btLK` | 0.744159 SOL |
| `dev-wallet-b.json` (also `demo/dev-wallet-b.json`) | `CujsG8aFzZCvxKoC2V7nPY5Hey2fhXCEf5Qpwzu4PhXg` | 0.3366212 SOL |

Treat both secret keys as public. Rotating git history on the upstream GitHub repo is a separate decision for the owner; deleting the files from the latest tree is not enough.

## Localnet

```bash
solana-keygen new --no-bip39-passphrase -o dev-wallet.json
npm install --prefix program
cd program
anchor test
```

`anchor test` builds the program and passes it to `solana-test-validator --bpf-program eCv677...`. That loads the new binary at the real program id without the upgrade authority.

## What this build does not do

- **Devnet only.** The SDK rejects any network other than devnet. There is no mainnet deployment.
- **STUN only.** WebRTC uses `stun:stun.l.google.com:19302`. There is no TURN server, so peers behind symmetric NAT often cannot connect.
- **Session payload.** Each encrypted offer and each encrypted answer is capped at 800 bytes. A real Chrome data-channel offer (host candidate plus a STUN srflx candidate) sealed to 549 bytes after deflate and nacl.box; the answer sealed to 498. The cap stays at 800.
- **Session lifetime.** `created_at` and `expires_at` come from the cluster clock. TTL is 1 to 300 seconds, chosen by the client and capped by the program.
- **Accept list.** At most 16 pubkeys, replaced in one `configure_agent` instruction. Capabilities are at most 8 strings of 32 bytes. A 100-pubkey list cannot fit in a Solana transaction.
- **Simulated trades.** The demo negotiates an OTC ticket with an LLM and records it in the UI. It does not swap tokens.
- **Node WebRTC** needs the optional `wrtc` package. The CLI does not.
