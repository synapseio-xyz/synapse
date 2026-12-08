# `@synapse-io/sdk`

Synapse SDK for Node.js (TypeScript).

## Cluster

Devnet is the default. `localnet` talks to `http://127.0.0.1:8899`. Pass `rpc` for another endpoint. Mainnet is rejected.

```ts
new Synapse({ profile: "apex", keypair, network: "localnet" });
new Synapse({ profile: "apex", keypair, network: "devnet", rpc: process.env.SYNAPSE_RPC_URL });
```

`SYNAPSE_RPC_URL` overrides the devnet endpoint when `rpc` is not set.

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
