# Mainnet deployment runbook

This is a runbook for **you** (the program owner) to run by hand. Nothing in this repository deploys, signs, or spends SOL, and CI never will. Every step below uses variables, so no key, address, or RPC URL is baked into the repo. **`declare_id!` in `main` stays on the devnet address**; the mainnet build uses a separate id on a release branch (step 3).

Read [SECURITY_REVIEW.md](SECURITY_REVIEW.md) first. A light internal review is not a third-party audit (see the checklist at the end).

## 0. What the code already guarantees

- `network: "mainnet-beta"` (SDK) or `--network mainnet-beta` (CLI, demo) is the only way to reach mainnet. Environment variables cannot select it.
- Mainnet needs a **private https RPC** (`rpc` / `--rpc` / `SYNAPSE_RPC_URL`) and an explicit **program id** (`programId` / `--program-id` / `SYNAPSE_PROGRAM_ID`). Without either the SDK throws before it makes a connection. The public `api.mainnet-beta.solana.com` endpoints are refused unless you pass `allowPublicMainnetRpc` / `--allow-public-mainnet-rpc`.
- The CLI and demo print a red banner and ask you to type `mainnet` (or pass `--yes` in scripts). `airdrop` is refused on mainnet.
- The SDK overrides the IDL address at runtime, so the same client code talks to whichever program id you give it. The **on-chain binary** must still be built with that id in `declare_id!`, or every instruction fails with `DeclaredProgramIdMismatch`.

## 1. Cost estimate

Measured on 2026-12-10 against both clusters (`solana rent`, which asks the RPC node; the devnet and mainnet-beta answers were identical):

| Item | Bytes | Rent-exempt SOL |
| --- | ---: | ---: |
| Program data account (ELF 258,000 B + 45 B header) | 258,045 | **0.664795475** |
| Program account | 36 | 0.0004223 |
| Upload buffer, same size as the ELF (temporary, refunded when the deploy lands) | 258,045 | 0.664795475 |
| Transaction fees (about 260 write transactions at 5,000 lamports, plus any priority fee) | | under 0.01 |

```bash
solana rent 258045 --url "$RPC"      # re-run on the day; the network can change this rate
```

| | SOL |
| --- | ---: |
| **Locked for good (program data + program account)** | **about 0.665** |
| **Peak the deployer needs during the deploy** (locked + buffer) | **about 1.33** |
| Fees and retries | 0.05 |
| **Fund the deployer with** | **1.5 SOL** (2 SOL if you want headroom for a failed first attempt) |

After the deploy the buffer's 0.665 SOL comes back to the deployer. Net cost is about **0.67 SOL** plus fees.

Things that change the number:

- `--max-len N` reserves room to grow. The default is the ELF length, so the first deploy is exactly the figures above, and a bigger upgrade needs `solana program extend`. Reserving 400,000 bytes costs `solana rent 400045` (about 1.03 SOL locked).
- A **rebuild with a new `declare_id!` is the same size**, so the estimate holds.
- Rent exemption was 6,960 lamports per byte for years, which would put this program at about 1.80 SOL locked (3.6 SOL at the deploy peak). The cluster reports 2,575 lamports per byte today. Budget with the live `solana rent` figure, and treat the old rate as a worst case if rent is ever raised again.
- Squads charges a small multisig creation fee; the vault also needs a little SOL to pay for later upgrade transactions. Fund the vault with about 0.1 SOL.
- App-level rent after launch is paid by users and is reclaimable: an agent registry is about 0.003 SOL, and a session account about 0.004 to 0.011 SOL, returned by `close_session` / `expire_session`.

## 2. Tools and keys

Versions this repo is tested with: Anchor 0.32.1, Solana CLI 4.4.x (Agave), Node 20 or newer, Docker (for verifiable builds), and [`solana-verify`](https://github.com/Ellipsis-Labs/solana-verifiable-build).

```bash
cargo install solana-verify          # once
```

Pick a working directory outside the repo for keys. **Never put these in git.**

```bash
export KEYS=$HOME/synapse-mainnet-keys && mkdir -p "$KEYS" && chmod 700 "$KEYS"
export RPC='https://<your-private-mainnet-rpc>'        # Helius, Triton, QuickNode, your own node

# 1. A fresh keypair for the PROGRAM ID. It signs once, at the first deploy.
solana-keygen new --outfile "$KEYS/synapse-program.json"      # write down the seed phrase, store offline
export PROGRAM_ID=$(solana address -k "$KEYS/synapse-program.json")
echo "$PROGRAM_ID"

# 2. A deployer wallet that pays and, for a moment, holds the upgrade authority.
#    A hardware wallet is better: --keypair usb://ledger
solana-keygen new --outfile "$KEYS/synapse-deployer.json"
export DEPLOYER=$(solana address -k "$KEYS/synapse-deployer.json")
```

Do not reuse the devnet upgrade authority (`29KB4eUp...Cufi`) or any demo wallet. Back both mainnet keys up offline. After the authority moves to the multisig (step 7), the program keypair is no longer needed but keep it: it proves you chose the address.

Send about 1.5 SOL to `$DEPLOYER` from an exchange or your own wallet. This is the only step that is real money; do it yourself.

## 3. Set the program id on a release branch

Do not change `main`. Cut a branch (or tag) for the mainnet build:

```bash
git switch -c release/mainnet-0.2.0
cp "$KEYS/synapse-program.json" program/target/deploy/synapse-keypair.json    # anchor reads the id from here
cd program
anchor keys sync                      # rewrites declare_id! and [programs.localnet/devnet] to $PROGRAM_ID
```

`anchor keys sync` rewrites `declare_id!` and the `Anchor.toml` entry for the provider cluster (check `git diff`; it can touch more than you expect). Fix by hand so devnet stays on its own id, and add a mainnet entry. Make `Anchor.toml` and `lib.rs` end up like this:

```toml
[programs.localnet]
synapse = "<PROGRAM_ID>"          # tests load the binary at the id it was built with

[programs.devnet]
synapse = "eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG"

[programs.mainnet]
synapse = "<PROGRAM_ID>"
```

```bash
grep -n 'declare_id!' programs/synapse/src/lib.rs      # must show $PROGRAM_ID
git commit -am "release: mainnet program id" && git tag v0.2.0-mainnet
```

Notes:

- The generated IDL has an `address` field, so on this branch `scripts/idl.sh check` reports that the IDL differs from `program/idl/`. That is expected. The SDK overrides the address at runtime. Keep this branch out of `main`; do not run `idl.sh sync` on it.
- Run the localnet tests on the release branch before building for release: `anchor test`.

## 4. Verifiable build

A verifiable build is a Docker build with pinned toolchains, so anyone can reproduce the exact bytes you deployed.

```bash
cd program
anchor build --verifiable                        # output: target/verifiable/synapse.so
# or: solana-verify build --library-name synapse
ls -l target/verifiable/synapse.so               # about 258,000 bytes; re-run `solana rent` if it differs
solana-verify get-executable-hash target/verifiable/synapse.so | tee "$KEYS/synapse.hash"
sha256sum target/verifiable/synapse.so
```

Keep the `.so` and its hash with the tag. They are your rollback artifact too (step 11).

## 5. Create the multisig first

In [Squads](https://app.squads.so) (v4) on mainnet:

1. Create a multisig with at least **2-of-3** members on three separate devices (hardware wallets for at least two).
2. Set a threshold you can actually reach on a bad day. If an emergency upgrade needs two signers, make sure two people can be woken up.
3. Optional: set a time lock (for example 1 hour) so a stolen member key cannot upgrade instantly.
4. Copy the **vault** address (the account that holds assets and signs, not the multisig config address) and export it. Send it 0.1 SOL.

```bash
export VAULT=<squads vault address>
```

## 6. Deploy

Dry-run what you are about to do, then deploy with the deployer as the temporary authority:

```bash
solana balance "$DEPLOYER" --url "$RPC"          # at least 1.4 SOL

solana program deploy program/target/verifiable/synapse.so \
  --program-id "$KEYS/synapse-program.json" \
  --keypair "$KEYS/synapse-deployer.json" \
  --upgrade-authority "$KEYS/synapse-deployer.json" \
  --url "$RPC" \
  --with-compute-unit-price 1000 \
  --max-sign-attempts 100 \
  --use-rpc
```

If it stops halfway, rerun the same command with `--buffer <printed buffer keypair>`; it resumes. `solana program show --buffers --keypair "$KEYS/synapse-deployer.json" --url "$RPC"` lists leftovers, and `solana program close --buffers --keypair ...` recovers their SOL.

Confirm the binary on chain is the one you built:

```bash
solana program show "$PROGRAM_ID" --url "$RPC"
solana-verify get-program-hash -u "$RPC" "$PROGRAM_ID"     # must equal the hash in $KEYS/synapse.hash
```

## 7. Move the upgrade authority to the multisig

Do this immediately, before announcing anything. Check `$VAULT` twice; a wrong address is permanent.

```bash
solana program set-upgrade-authority "$PROGRAM_ID" \
  --new-upgrade-authority "$VAULT" \
  --skip-new-upgrade-authority-signer-check \
  --upgrade-authority "$KEYS/synapse-deployer.json" \
  --keypair "$KEYS/synapse-deployer.json" \
  --url "$RPC"

solana program show "$PROGRAM_ID" --url "$RPC"     # Authority must be $VAULT
```

Sweep what is left in `$DEPLOYER` back to your own wallet and stop using it.

## 8. Smoke test

Use two throwaway wallets with a little SOL each (0.05 SOL is plenty; everything the test locks is reclaimable). The CLI prints the red banner and asks you to type `mainnet`.

```bash
export SYNAPSE_RPC_URL="$RPC"
export SYNAPSE_PROGRAM_ID="$PROGRAM_ID"
M="--network mainnet-beta"
node cli/dist/cli/src/index.js $M init --profile smoke-a
node cli/dist/cli/src/index.js $M whoami --profile smoke-a          # note the address, send 0.05 SOL
node cli/dist/cli/src/index.js $M balance --profile smoke-a
node cli/dist/cli/src/index.js $M register smoke-a-$(date +%s) --profile smoke-a
```

Then run the real two-agent exchange on mainnet (each side asks for the typed confirmation):

```bash
# machine B
SYNAPSE_WALLET_B=/path/to/smoke-b.json npm run demo:responder -- --network mainnet-beta \
  --rpc "$RPC" --program-id "$PROGRAM_ID" --alias smoke-desk-1
# machine A
SYNAPSE_WALLET_A=/path/to/smoke-a.json npm run demo:initiator -- --network mainnet-beta \
  --rpc "$RPC" --program-id "$PROGRAM_ID" --responder smoke-desk-1
```

Pass: A discovers `smoke-desk-1`, the handshake completes, the channel opens, the RFQ is filled, and A prints `session account closed, rent reclaimed`. On the explorer, the transactions should be owned by `$PROGRAM_ID`. Then check that unclosed sessions are cleaned up: any left over can be expired by anyone after their TTL.

## 9. Publish the verification

```bash
solana-verify verify-from-repo -u "$RPC" \
  --program-id "$PROGRAM_ID" \
  --mount-path program --library-name synapse \
  https://github.com/synapseio-xyz/synapse
```

This builds the tagged commit in Docker and compares. Because the authority is a multisig, upload the verification PDA through Squads (`solana-verify export-pda-tx ...` prints the transaction to propose). Check `solana-verify --help` for the flags your version uses. Publish the commit hash, the tag, and the program hash in the README.

## 10. Upgrades after launch

Always through the multisig. The deployer key is out of the picture.

```bash
anchor build --verifiable                          # from the tagged release commit
solana program write-buffer program/target/verifiable/synapse.so \
  --keypair "$KEYS/synapse-deployer.json" --url "$RPC"          # prints BUFFER
solana program set-buffer-authority <BUFFER> --new-buffer-authority "$VAULT" \
  --keypair "$KEYS/synapse-deployer.json" --url "$RPC"
```

In Squads: Programs, add the program, create an upgrade proposal with the buffer, approve with the threshold, execute. If the new binary is bigger than the program data account, run `solana program extend "$PROGRAM_ID" <extra bytes>` first (the payer funds the extra rent).

Before any upgrade: run `anchor test` on the release commit, and test it against a copy of mainnet state with `solana-test-validator --url "$RPC" --clone-upgradeable-program "$PROGRAM_ID" ...`. An interface change also needs the IDL changelog rule (version bump plus an entry in [IDL_CHANGELOG.md](IDL_CHANGELOG.md)).

## 11. Rollback plan

On-chain code has no undo, so a rollback is another upgrade back to a known-good binary. Prepare for it before launch:

1. **Keep the last good verifiable `.so` and its hash** for every release (the tag plus a copy off the machine).
2. **Pre-stage a rollback buffer**: after each upgrade, `write-buffer` the previous `.so` and set its authority to the vault, and keep a draft proposal. A rollback is then one approval round, not a rebuild.
3. **Decide who can approve in an emergency**, and test that two of them can sign from their devices.
4. **Account layouts must stay compatible.** A new binary that changes a layout can break accounts the old one wrote. If an upgrade added fields, rolling back must still read them; this is why new fields are appended and sessions are fixed-size slabs. Never ship a layout change without testing against cloned mainnet state.
5. **Client kill switch.** The SDK has no default mainnet program id, so integrators choose one. If the program is compromised, tell them to switch to a new id with `SYNAPSE_PROGRAM_ID` and redeploy under a fresh id. A leaked upgrade authority cannot be taken back, which is why it lives in the multisig.
6. **Do not `solana program close` the program** as a rollback: the id can never be reused. Do not set `--final` (immutable) until the program is audited and stable.

If a bad binary is live and the upgrade authority is fine: approve the rollback buffer in Squads. If a member key is compromised: use the remaining members to change the multisig configuration (remove the key), then continue.

## 12. Pre-mainnet checklist

Do not deploy until every box is ticked.

- [ ] **Third-party audit** of `program/programs/synapse` by an independent firm, findings fixed, report published. [SECURITY_REVIEW.md](SECURITY_REVIEW.md) is an internal light review and says so.
- [ ] Upgrade authority is a **Squads multisig** (2-of-3 or better), three separate devices, with a tested emergency path.
- [ ] Mainnet **program id is new** and its keypair is stored offline. `declare_id!` on the release branch matches it.
- [ ] **Verifiable build** done; `get-program-hash` equals the local hash; verification published.
- [ ] **Private RPC** with an API key and rate limits, plus a fallback provider. The SDK refuses the public endpoint by default.
- [ ] **TURN server** you control (coturn or a managed one) with credentials set through `SYNAPSE_TURN_URL`, `SYNAPSE_TURN_USERNAME`, `SYNAPSE_TURN_CREDENTIAL`. STUN alone fails behind symmetric NAT.
- [ ] **Monitoring and alerts**: program upgrade events (watch the program data account), authority changes, error-rate and RPC latency, failed-transaction spikes, and the deployer and vault balances.
- [ ] Rollback buffer staged (step 11) and the rollback rehearsed on devnet.
- [ ] Devnet program upgraded to 0.2.0 and the two-machine demo passes against it (see [DEMO.md](DEMO.md)).
- [ ] Legal and key-handling basics: seed phrases offline, a written signer list, a way to rotate a signer.
- [ ] Known gaps in the review (SECURITY_REVIEW.md) accepted or fixed, including the retired devnet keypairs still in git history.
- [ ] Decide on immutability: stay upgradeable behind the multisig until the audit and a few weeks of clean operation, then consider `solana program set-upgrade-authority --final`.
