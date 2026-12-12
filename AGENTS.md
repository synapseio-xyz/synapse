# AGENTS.md

Rules for this repository. Phase 2 (broader SDK integration) is a later branch. On this branch, change the SDK only when the IDL changes or the client would not compile or would mis-handle the new accounts.

## What Synapse is

Solana devnet program (`program/`, Anchor 0.32.1) for agent registration and a short-lived handshake session. The TypeScript SDK (`sdk/`, `@synapse-io/sdk`) and CLI (`cli/`) talk to that program. After the handshake, media is WebRTC, off chain. `demo/` runs two trading desks. `web/` is the marketing and dashboard site. `relay/` is an optional LLM proxy.

Program id, which must not change:

```
eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG
```

## Build and test

Anchor CLI, the Rust crate, and the JS clients are all **0.32.1**. `install.sh` installs that CLI. Do not pin the clients back to 0.30 or the install script back to 0.29.

```bash
npm install
npm run build
solana-keygen new --no-bip39-passphrase -o dev-wallet.json   # once; gitignored
npm install --prefix program
cd program && anchor test
```

`anchor test` uses localnet. It must not deploy to devnet. `[provider].cluster` in `program/Anchor.toml` stays `Localnet`.

When the program changes, regenerate and commit the IDL in the same change:

```bash
cd program && anchor build && npm run sync-idl
```

That refreshes `sdk/src/idl.json` and `sdk/src/synapse.ts`. CI compares them to a fresh `anchor build`.

## Keys

Do not commit wallet or keypair JSON. `.gitignore` covers `*wallet*.json`, `*keypair*.json`, and `.keys/`. Do not add keypairs to a package `files` list.

The demo loads `SYNAPSE_WALLET_A` / `SYNAPSE_WALLET_B` or generates `.keys/dev-wallet-a.json` and `.keys/dev-wallet-b.json` and airdrops devnet SOL. See `.env.example` and `DEPLOYMENT.md`.

Two devnet keypairs used to be committed (`ZtLFmVzQWYCDUvdjVXgF8QYjTJFE81GqTyvQ8p1btLK` and `CujsG8aFzZCvxKoC2V7nPY5Hey2fhXCEf5Qpwzu4PhXg`). They are still in git history and still hold devnet SOL. Do not move those funds from an agent. The owner sweeps them.

The devnet upgrade authority is `29KB4eUpA8VZ3qYbFya4Aem77vHP3UkpNCRZWXD7Cufi`. It is not in the repo. Do not deploy.

Never change `declare_id!` on `main` and never set a mainnet program id in code; the mainnet build uses a release branch (`docs/MAINNET.md`).

## Program rules already enforced

- `create_session` stores `responder_registry.owner`. A passed-in responder pubkey that differs is `ResponderMismatch`.
- `created_at` / `expires_at` are the cluster clock plus a TTL of 1..=300 seconds. The `nonce` argument is only a PDA seed.
- `register_agent` allocates the exact registry size. `configure_agent` reallocates, paid by the owner, and rejects oversize alias, category, capability, and accept-list inputs. Caps: alias 32 bytes, category 32 bytes, 8 capabilities of 32 bytes, 16 accept-list pubkeys.
- Session accounts are sized to the offer, then reallocated when the answer is stored. Each ciphertext is at most 800 bytes.
- `close_session` returns rent to the initiator. `expire_session` does the same once `expires_at` is in the past, and anyone may call it.

## Honest limits

- Devnet is the default cluster. `localnet` and a custom `rpc` are supported. Mainnet is an explicit opt-in (`network: "mainnet-beta"` / `--network mainnet-beta`) that needs a private https RPC and a program id; env vars cannot select it. There is no mainnet deployment, and nothing here deploys. See `docs/MAINNET.md`.
- WebRTC ICE defaults to STUN (`stun:stun.l.google.com:19302`). TURN is optional via `iceServers` or `SYNAPSE_TURN_URL`.
- A Chrome data-channel offer with a host candidate and a STUN srflx candidate sealed to 549 bytes, and the answer to 498, both under the 800-byte program cap. Do not raise that cap unless a new measurement exceeds it.
- Demo "trades" are LLM chat about a fictional SYN ticket. No token is swapped.
- Handshake ciphertexts have to fit in one transaction (800 bytes). The SDK deflates the SDP before sealing it. The measured Chrome offer and answer fit. A payload that still exceeds 800 bytes fails before it is sent.
- `wrtc` or `@roamhq/wrtc` is optional and is required only for Node WebRTC.

## Layout

| Path | Role |
| --- | --- |
| `program/` | Anchor program and localnet tests |
| `sdk/` | Client. Vendored IDL |
| `cli/` | Command line on top of the SDK |
| `demo/` | Two-agent OTC demo |
| `web/` | Site |
| `relay/` | LLM relay |
