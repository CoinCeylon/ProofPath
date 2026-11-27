# Preprod deployment (credential registry)

Tools that put the Aiken credential registry on Cardano Preprod. Owner: Janitha. Plan: queue on 26 Nov, deploy on 28 Nov.

| Step | What | Status |
|---|---|---|
| 6a | `preprod-plan.json`: each fixture issuer's applied policy id, the registry address, and the ordered transactions | Done (offline) |
| 6b | Run script: build and sign those transactions, with a dry run on Lucid's emulator | Done |
| 6c | Funded run on Preprod | Done 27 Nov: all nine transactions on chain, see `preprod-run.json` |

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

## Running the plan

```sh
npm run deploy:run                      # dry run on Lucid's emulator: no funds, no network
npm run deploy:run -- --preprod         # check the wallet and Blockfrost access, submit nothing
npm run deploy:run -- --preprod --yes   # submit the nine transactions to Preprod
```

Every run first applies the scripts with Lucid (Lucid Evolution 0.8.9) and refuses to continue unless each policy id, hash and address matches what the Aiken CLI put in the plan.

The **dry run** submits every transaction to Lucid's emulator. The emulator applies the ledger rules and runs the Aiken scripts, so a transaction the scripts would reject fails here too. Afterwards the registry address must hold exactly the planned tokens, each with its datum. The tests also check two things are refused: an operator minting gate staff (by the minting policy) and spending a registry output without burning its token (by the registry address).

The **Preprod run** needs, in the repo's `.env` (never committed; see `.env.example`):

| Variable | What |
|---|---|
| `BLOCKFROST_PREPROD_PROJECT_ID` | Optional. A Blockfrost project for Cardano Preprod. Without it the script uses Koios's public Preprod API (`preprod.koios.rest`), which needs no key, so a free Blockfrost project can go to Midnight instead |
| `PREPROD_WALLET_SEED` | The 24-word seed of a test-only wallet with at least 40 tADA from the Preprod faucet |

The wallet only pays fees and the minimum ada locked with each token; the fixture issuer keys sign as the issuers. A submitted run writes `preprod-run.json` with every transaction hash.

## The Preprod registry (27 Nov 2026)

The fixture registry is live on Preprod at `addr_test1wq59970h87k63h3akwra82xs8htuf9nq2dct2uuf8xdgwrsa84q4n`, holding 7 tokens: both schools' approvals of `operator-1`, and the credentials for `driver-1`, `gate-a`, `gate-b`, `driver-x` and `driver-sub-1`. Gate A's old phone was minted and then burned. `preprod-run.json` lists the transaction behind each step; look any of them up on a Preprod explorer.

It took three runs, because Blockfrost confirms a transaction before its address indexes catch up. The script now waits for the wallet and the registry address to show each transaction before the next one, and a rerun skips anything already on chain (steps marked `skipped` in the record were submitted by an earlier run; their hash is that original transaction).
