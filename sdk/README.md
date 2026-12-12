# `@synapse-io/sdk`

Synapse SDK for Node.js (TypeScript).

## Cluster

Devnet is the default. `localnet` talks to `http://127.0.0.1:8899`. Pass `rpc` for another endpoint.

```ts
new Synapse({ profile: "apex", keypair, network: "localnet" });
new Synapse({ profile: "apex", keypair, network: "devnet", rpc: process.env.SYNAPSE_RPC_URL });
```

`SYNAPSE_RPC_URL` overrides the endpoint when `rpc` is not set, and `SYNAPSE_PROGRAM_ID` (or the `programId` option) overrides the program id on any network. Neither can select mainnet.

### Mainnet-beta (explicit opt-in)

Mainnet moves real SOL and is never the result of a default or an environment variable. It needs all of:

- `network: "mainnet-beta"`
- a **private https RPC** in `rpc` or `SYNAPSE_RPC_URL`. The public `api.mainnet-beta.solana.com` endpoints are refused unless you pass `allowPublicMainnetRpc: true` (or set `SYNAPSE_ALLOW_PUBLIC_MAINNET_RPC=1`) for a quick read.
- the mainnet **program id** in `programId` or `SYNAPSE_PROGRAM_ID`. There is no built-in default; construction throws a clear error without it.

```ts
const synapse = new Synapse({
  profile: "apex",
  keypair,
  network: "mainnet-beta",
  rpc: process.env.SYNAPSE_RPC_URL,        // e.g. a Helius or Triton URL
  programId: process.env.SYNAPSE_PROGRAM_ID,
});
```

It logs a `MAINNET-BETA` warning when it starts. `resolveCluster()` and `mainnetBanner()` are exported if you need the same checks. There is no mainnet deployment yet; see [docs/MAINNET.md](../docs/MAINNET.md).

## Identity

Pass one of these. Construction does not invent a key.

- `keypair`: a `Keypair` from `@solana/web3.js`
- `secretKey`: a JSON array of 64 numbers, or a base58 string that decodes to 64 bytes
- `ephemeral: true`: generate a throwaway key for this process and print a warning. It is not saved.

```ts
import { Synapse } from "@synapse-io/sdk";

const synapse = new Synapse({
  profile: "apex-capital",
  secretKey: process.env.SYNAPSE_SECRET_KEY,
  network: "devnet",
});
```

## ICE

The default peer connection uses `stun:stun.l.google.com:19302`. There is no TURN server unless you set one. Pass `iceServers`, or:

```bash
SYNAPSE_STUN_URLS=stun:stun.example.com:19302
SYNAPSE_TURN_URL=turn:turn.example.com:3478
SYNAPSE_TURN_USERNAME=agent
SYNAPSE_TURN_CREDENTIAL=secret
```

`SYNAPSE_ICE_SERVERS` is a JSON array and replaces the STUN/TURN pair. TURN is what lets peers connect when a STUN reflexive candidate is not enough.

## Tests

`npm test` runs the SDK suite: in-memory and file adapters, firewall preservation, and encrypted SDP size. If `solana-test-validator` is on `PATH` and `program/target/deploy/synapse.so` exists, it also runs a local validator test: register, publish without wiping the accept list, handshake, answer, close.
