# Preprod deployment (credential registry)

Tools that put the Aiken credential registry on Cardano Preprod. Owner: Janitha. Plan: queue on 26 Nov, deploy on 28 Nov.

| Step | What | Status |
|---|---|---|
| 6a | `preprod-plan.json`: each fixture issuer's applied policy id, the registry address, and the ordered transactions | Done (offline) |
| 6b | Run script: build and sign those transactions, with a dry run that needs no funds | Next |
| 6c | Funded run on Preprod | Waiting on a funded wallet and a Blockfrost key |

## The plan

```sh
npm run deploy:plan   # needs the pinned aiken (contracts/aiken/README.md); no network, no secrets
```

It builds the Aiken project and applies `credential(issuer, kind, registry)` to each issuer in `fixtures/registry.json`:

- `issuer`: the issuer's Cardano key hash, BLAKE2b-224 of the same Ed25519 key that signs its registry actions;
- `kind`: `Operator` or `School`;
- `registry`: the `registry_address` validator's script hash.

The result is one policy id per issuer, plus the registry's testnet address. Then it lists the transactions that recreate the fixture registry:

1. both schools approve `operator-1`;
2. each credential is minted, including the substitute driver's day credential (12 hours from when it is minted);
3. `school-a` mints gate A's old phone, then burns it.

`plutus.json` is never changed: parameters are applied in a temporary copy.

**Test data only.** The issuer keys are the public fixture keys, so anyone can sign as these issuers. That's fine for a Preprod demo, but real issuers need their own keys.
