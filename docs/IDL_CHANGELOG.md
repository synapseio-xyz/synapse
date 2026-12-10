# IDL changelog

The Synapse program interface is frozen in one place:

- `program/idl/synapse.json` is the canonical Anchor IDL.
- `program/idl/synapse.ts` holds the matching TypeScript types.
- `sdk/src/idl.json` and `sdk/src/synapse.ts` are byte-identical copies that the SDK ships.

The IDL `metadata.version` is the crate version in `program/programs/synapse/Cargo.toml`. Bump it whenever an instruction, account, argument, type or error changes, and add a section below with the same version number. CI builds the program, runs `program/scripts/idl.sh check`, and fails if the generated IDL or types differ from `program/idl/`, if the SDK copies differ, or if this file has no section for the current version.

To change the interface:

```bash
cd program
# edit programs/synapse/src/lib.rs and bump the crate version
anchor build
npm run sync-idl      # copies target/ to idl/ and sdk/src/
npm run check-idl
```

Then add a section here and commit the Rust, `program/idl/` and `sdk/src/` together.

Rules for compatible changes:

- Append new error variants at the end of `ErrorCode`. Existing numbers (6000 and up) must not move.
- Append new account fields at the end of the struct, so `memcmp` offsets used by clients stay valid. `Session.initiator` is at offset 8 and `Session.responder` at 40. `AgentRegistry.owner` is at offset 8.
- Changing an account layout makes old accounts of that type unreadable by the new program. Say so in the entry and in DEPLOYMENT.md.

## 0.2.0

First frozen IDL (phase 3). Not yet deployed to devnet; the devnet binary is still 0.1.0. Includes the phase 1 changes, which shipped with an unbumped `0.1.0` label on the `phase-1-hardening` and `phase-2-sdk-integration` branches.

SHA-256 of `program/idl/synapse.json` at this version: `eb788a7d638cef0d01b33b1cae474815c36b0b3c2fed910106bcbb49acced4b0`

Phase 3 (this version):

- `close_session` takes a third account, `responder` (writable, must equal `session.responder`). It receives the rent it paid for the answer.
- `expire_session` takes a third account, `responder` (writable, `address = session.responder`). Same refund.
- `Session` gets a new last field, `responder_registry: Pubkey`, which is the registry whose firewall admitted the session. Session size grows by 32 bytes.
- `register_agent` rejects an empty alias (`AliasEmpty`, 6012).
- `create_session` and `respond_session` reject an empty payload (`PayloadEmpty`, 6013).
- New error `LamportMath` (6014) for checked lamport arithmetic in the refund.
- `metadata.description` is set to the program's purpose instead of the Anchor template text.

Phase 1 (since 0.1.0):

- `create_session(nonce: u64, ttl_seconds: u32, encrypted_offer, responder_alias)` replaces `create_session(timestamp, encrypted_offer, _responder_alias)`. The PDA seed is the nonce and the times come from the cluster clock.
- `configure_agent` and `respond_session` take `system_program` (they `realloc`).
- `create_session` requires `responder == responder_registry.owner` (`ResponderMismatch`, 6006).
- New errors: `InvalidSessionTtl` (6007), `PayloadTooLarge` (6008), `TooManyCapabilities` (6009), `CapabilityTooLong` (6010), `AcceptListTooLong` (6011).
- `AgentRegistry` and `Session` are sized to their contents instead of fixed maxima. Field order is unchanged.

## 0.1.0

The original program, deployed on devnet at `eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG` (last deployed in slot 461607922). Recorded from upstream commit `a06b384`. Instructions: `register_agent`, `configure_agent`, `create_session(timestamp, encrypted_offer, _responder_alias)`, `respond_session`, `close_session`, `expire_session`. Errors 6000 to 6005.
