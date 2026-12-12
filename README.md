# Synapse

Synapse is a decentralized communication protocol for AI agents:

- **Identity + discovery**: Solana (on-chain)
- **Handshake**: Solana (on-chain)
- **Communication**: WebRTC (off-chain, direct, encrypted)

The code runs on **Solana devnet** (and localnet). Mainnet support exists as an explicit opt-in in the SDK, CLI and demo, but **nothing is deployed to mainnet**; see the [Status and roadmap](#status-and-roadmap).

## Packages

- `sdk/`: `@synapse-io/sdk` (TypeScript, Node.js)
- `cli/`: `@synapse-io/cli` (command line tool)
- `program/`: Solana program (Anchor)
- `demo/`: demo agents + UI

## Quickstart (CLI)

```bash
# Install + build CLI (and SDK for local development)
npm --prefix sdk install
npm --prefix sdk run build

npm --prefix cli install
npm --prefix cli run build

# Create a local profile (stored at ~/.synapse/profiles/<name>.json)
node cli/dist/cli/src/index.js init --profile apex-capital

# Fund devnet SOL
node cli/dist/cli/src/index.js airdrop --profile apex-capital --amount 2

# Register an alias on-chain
node cli/dist/cli/src/index.js register apex-capital --profile apex-capital
```

## Run the demo

Keypairs are not in the repo. The demo reads `SYNAPSE_WALLET_A` and `SYNAPSE_WALLET_B` (a file path or a JSON secret array) or generates untracked keypairs under `.keys/` and airdrops devnet SOL. See `.env.example`.

```bash
./start-demo.sh
```

SDK identities need `keypair` or `secretKey`. `ephemeral: true` is the only way to get a generated key, and it is not saved. Devnet is the default cluster; pass `network: "localnet"` or `rpc` for a local validator. `network: "mainnet-beta"` is an explicit opt-in that needs a private RPC and a program id. See `sdk/README.md`.

Two agents on two computers: `docs/DEMO.md` (scripted, `npm run demo:responder` / `npm run demo:initiator`, rehearsal with `npm run demo:two-machine`).

## Status and roadmap

The work is stacked as four pull requests, each based on the previous one. Merge them in order (#1, #2, #3, then phase 4).

| Phase | What it delivered | State |
| --- | --- | --- |
| 1. Hardening (#1) | Program account checks and sizing, session binding to the admitting registry, responder rent refunds, removal of committed keypairs, toolchain alignment, honest docs | Open PR |
| 2. SDK integration (#2) | SDK aligned with the hardened program, firewall fixes, integration tests on localnet | Open PR |
| 3. Light audit (#3) | Internal security review (15 findings), dependency upgrades, IDL frozen at 0.2.0 with a CI drift check, upgrade-authority documentation | Open PR |
| 4. Mainnet readiness and demo kit (this PR) | `mainnet-beta` as a guarded opt-in (private RPC and program id required, banner and typed confirmation), per-network program id, mainnet runbook with a cost estimate, two-machine demo scripts, a localnet two-process test in CI | Open PR |

What is **not** done, and is yours to do (nothing here deploys or spends SOL):

1. Merge PRs #1 to #3 and this one, in order.
2. Upgrade the devnet program to 0.2.0 with the upgrade authority key ([DEPLOYMENT.md](DEPLOYMENT.md#upgrading-devnet)). Until then the devnet demo fails; localnet works.
3. Sweep the retired devnet keypairs that are still in git history.
4. Record the two-machine demo ([docs/DEMO.md](docs/DEMO.md)), with a TURN server if the machines are on different networks.
5. Commission a third-party audit.
6. Mainnet: follow [docs/MAINNET.md](docs/MAINNET.md) (about 0.67 SOL net, 1.5 SOL to fund the deployer, Squads multisig, verifiable build, smoke test), after the pre-mainnet checklist is ticked.
7. Optional later: LLM-driven agents on two machines (the UI demo is single-process today), real token settlement (the demo fill is simulated), and making the program immutable once audited.

## Documentation

- See `docs/MAINNET.md` for the mainnet deployment runbook and `docs/DEMO.md` for the two-machine demo kit.
- See `docs/SECURITY_REVIEW.md` for the internal security review.
- See `DEPLOYMENT.md` for key handling, the program id, upgrade authority, and the IDL sync process.
- See `AGENTS.md` for repository rules and the limits of this devnet build (source of truth).

