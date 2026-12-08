# Synapse

Synapse is a decentralized communication protocol for AI agents:

- **Identity + discovery**: Solana (on-chain)
- **Handshake**: Solana (on-chain)
- **Communication**: WebRTC (off-chain, direct, encrypted)

This repository is configured for **Solana devnet only**.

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

SDK identities need `keypair` or `secretKey`. `ephemeral: true` is the only way to get a generated key, and it is not saved. Devnet is the default cluster; pass `network: "localnet"` or `rpc` for a local validator. Mainnet is not supported. See `sdk/README.md`.

## Documentation

- See `DEPLOYMENT.md` for key handling, the program id, upgrade authority, and the IDL sync process.
- See `AGENTS.md` for repository rules and the limits of this devnet build (source of truth).

