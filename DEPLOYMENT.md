# Deployment

Synapse in this repository is a **Solana devnet** program plus off-chain WebRTC. `anchor test` runs on a local validator. It does not deploy. The step-by-step mainnet runbook, with a cost estimate and a pre-mainnet checklist, is [docs/MAINNET.md](docs/MAINNET.md); the demo kit is [docs/DEMO.md](docs/DEMO.md).

## Program id

```
eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG
```

`declare_id!` in `program/programs/synapse/src/lib.rs` and `[programs.localnet]` / `[programs.devnet]` in `program/Anchor.toml` must stay on that address. `anchor keys sync` rewrites it from `target/deploy/synapse-keypair.json`. Do not run that against a freshly generated keypair.

## Upgrade authority

Checked on devnet on 2026-12-10 with `solana program show eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG --url devnet`:

| | |
| --- | --- |
| Loader | BPF upgradeable (`BPFLoaderUpgradeab1e11111111111111111111111`) |
| Program data | `2RTgsjpVCydg6Xb7kUS3AzndEpdwsQu5YWJBjeABHr9h` |
| Upgrade authority | `29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi` |
| Last deployed slot | 461607922 |
| Program data length | 253,520 bytes |

`29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi` is an ordinary system-owned wallet (`solana account` shows owner `11111111111111111111111111111111`, no data), not a multisig or a program-derived address. A single private key can replace the program at any time. Its keypair is **not** in this repo. Keep it offline, separate from demo wallets, and never commit it.

To re-check before any upgrade:

```bash
solana program show eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG --url devnet
solana account 29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi --url devnet
```

Nothing in this repository changes the authority, and CI never deploys.

### Upgrading devnet

The devnet binary is the original 0.1.0 program (see [docs/IDL_CHANGELOG.md](docs/IDL_CHANGELOG.md)). The 0.2.0 SDK in this repo needs the 0.2.0 program: `create_session` takes a nonce and a TTL, `configure_agent` and `respond_session` reallocate, and `close_session` / `expire_session` take the responder. Until the program is upgraded, use localnet.

Only the holder of the upgrade authority should do this, and only on purpose:

```bash
cd program
anchor build
npm run check-idl                      # the binary matches the committed IDL
ls -l target/deploy/synapse.so         # 0.2.0 is about 258,000 bytes

# Confirm you hold the authority.
solana address -k /path/to/upgrade-authority.json   # must print 29KB4eUp...Cufi

# The new binary is larger than the 253,520-byte program data account.
# `solana program deploy` auto-extends it, or extend explicitly with headroom:
solana program extend eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG 20000 \
  --url devnet --keypair /path/to/upgrade-authority.json

solana program deploy target/deploy/synapse.so \
  --program-id eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG \
  --upgrade-authority /path/to/upgrade-authority.json \
  --keypair /path/to/upgrade-authority.json \
  --url devnet

solana program show eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG --url devnet   # new slot, same authority
```

`anchor upgrade target/deploy/synapse.so --program-id eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG --provider.cluster devnet --provider.wallet /path/to/upgrade-authority.json` does the same deploy step. The deploy writes a temporary buffer (rent for about 258 KB, roughly 0.67 devnet SOL, returned when the upgrade lands); `solana program close --buffers` recovers a buffer left by a failed attempt. If you also publish the IDL on chain, run `anchor idl upgrade` with the same authority.

Account effects of the upgrade:

- Agent registries keep their layout and work unchanged.
- The 0.2.0 `Session` has one more field at the end. Old devnet sessions are fixed 4008-byte slabs, so they still deserialize (the new field reads as the default key). On 2026-12-10 devnet held 46 of them, all past `expires_at`; anyone can `expire_session` them and the full rent goes back to each initiator.
- 11 older 508-byte session accounts predate even the 0.1.0 layout and cannot be decoded by 0.1.0 or 0.2.0. Their rent (about 0.05 devnet SOL in total) stays locked.

### Mainnet recommendation

There is no mainnet deployment. The full procedure is [docs/MAINNET.md](docs/MAINNET.md). In short, before there is one:

1. Make the upgrade authority a multisig, for example a [Squads](https://squads.so) v4 vault with at least 2-of-3 signers on separate devices. Deploy the program with your own key, then hand the authority to the vault: `solana program set-upgrade-authority <PROGRAM_ID> --new-upgrade-authority <SQUADS_VAULT> --skip-new-upgrade-authority-signer-check`. Check the vault address twice; a wrong address cannot be undone.
2. Use verifiable builds (`solana-verify build`, or `anchor build --verifiable`) and publish the hash, so users can check that the deployed binary matches a tagged commit.
3. Use a mainnet program id that is separate from devnet, and keep its authority separate from the devnet one.
4. Once the interface is stable and audited by a third party, consider making the program immutable with `solana program set-upgrade-authority <PROGRAM_ID> --final`. That is irreversible: no more bug fixes at that address, only a new program id and a migration.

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

- **No mainnet deployment.** The SDK connects to devnet by default, to localnet with `network: "localnet"`, or to a custom RPC with `rpc` / `SYNAPSE_RPC_URL`. `network: "mainnet-beta"` is a deliberate opt-in that needs a private https RPC and a program id (`programId` / `SYNAPSE_PROGRAM_ID`) and has no default id. Nothing is deployed there; the owner runs [docs/MAINNET.md](docs/MAINNET.md).
- **No TURN by default.** WebRTC uses `stun:stun.l.google.com:19302` unless `iceServers`, `SYNAPSE_ICE_SERVERS`, or `SYNAPSE_TURN_URL` with `SYNAPSE_TURN_USERNAME` and `SYNAPSE_TURN_CREDENTIAL` configure a relay. Without TURN, peers behind symmetric NAT often cannot connect.
- **Session payload.** Each encrypted offer and each encrypted answer is capped at 800 bytes. A real Chrome data-channel offer (host candidate plus a STUN srflx candidate) sealed to 549 bytes after deflate and nacl.box; the answer sealed to 498. The cap stays at 800.
- **Session lifetime.** `created_at` and `expires_at` come from the cluster clock. TTL is 1 to 300 seconds, chosen by the client and capped by the program.
- **Session rent.** The initiator pays rent for the offer and the responder for the answer. `close_session` (initiator) or `expire_session` (anyone, after `expires_at`) returns each share to whoever paid it.
- **Accept list.** At most 16 pubkeys, replaced in one `configure_agent` instruction. Capabilities are at most 8 strings of 32 bytes. A 100-pubkey list cannot fit in a Solana transaction.
- **Simulated trades.** The demo negotiates an OTC ticket with an LLM and records it in the UI. It does not swap tokens.
- **Node WebRTC** needs the optional `wrtc` or `@roamhq/wrtc` package (installed as optional dependencies of the SDK). The CLI does not.
