# Preprod deployment (credential registry)

Tools that put the Aiken credential registry on Cardano Preprod and seal each van's day with the trip-seal validator. Owner: Janitha. Plan: registry queued 26 Nov, deployed 27 Nov; relayer and seals 28 Nov.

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

To check the live registry at any time (read only, no wallet needed):

```sh
npm run deploy:check
```

It reads every registry output from Preprod and checks the keys the seal depends on: `driver-1`, `gate-a` and `gate-b` are valid, gate A's burned old phone is `not_registered`, `driver-x` (whose operator no school approved) is `operator_not_approved`, school B's gate phone at school A is `wrong_school`, and the driver signing as gate staff is `wrong_role`. On 2 Dec all seven checks passed.

Then it reads every output at the seal address and checks `preprod-seal-run.json` against them: each recorded trip's token is in exactly one output, from the recorded transaction, with the recorded trip, day, outcome, faults and receipts root. It rebuilds the rehearsal day from its cutoff and checks every receipt's inclusion path against the root read from chain, not the one in the record. Seals at the address that the record doesn't name (such as the 7 Dec coordinator day) are listed, not failed. The record's Midnight ids must be confirmed in `contracts/compact/preprod-receipts.json`; run `npm run preprod:receipts -w @proofpath/collector` first to refresh that from Midnight's indexer. On 7 Dec every check passed: three seals, 15 of 15 receipts in their roots on chain, and both Midnight ids confirmed.

## Demo phones on the registry

Keys made on real phones (Device Setup) get their credentials on the coordinator (Issuer Controls), but the trip-seal validator checks every gate batch against the registry on Preprod, which only holds the fixture keys. A batch signed by a phone key that isn't there is left out of the seal. After the demo phones have registered their keys and been given credentials on the staging coordinator:

```sh
npm run deploy:phones              # lists what the coordinator has that Preprod lacks; submits nothing
npm run deploy:phones -- --yes     # mints those credentials on Preprod, then checks each key
```

It reads the coordinator's registry (`--api <url>`, default `PROOFPATH_API_URL` or `http://localhost:8787`, as `--as <actor>`, default `reviewer-1`) and mints every active driver and gate staff credential Preprod doesn't hold yet, signed by the same fixture issuer keys. A day credential keeps the end time the coordinator gave it (it is skipped if it ends within 15 minutes or more than 23 hours ahead). Expired credentials and issuers the plan doesn't know are skipped. Revocations are not copied: a key revoked on the coordinator but still live on Preprod is printed for review. After minting it reads the registry back and checks each key the way the seal will (a gate phone at its own school, a driver at an approving school), and adds the run to `preprod-phones.json`. Each mint locks about 2 tADA with the token. A phone keeps its key across walkthrough runs, so each phone needs this once.

On 8 Dec the staging coordinator held only the fixture credentials, all already on Preprod: nothing to mint.

# Relayer (trip seals)

Once a day per van, after the cutoff, the relayer seals every trip of that van in one transaction with `trip_seal(registry, coordinator)` (see `contracts/aiken/README.md`).

| Step | What | File |
|---|---|---|
| Day manifest | The coordinator signs, after the cutoff, each trip's required gate and stop stages, its school policies, its final plan version and a root over its verified plan edits | `packages/protocol/src/manifest.ts` |
| Manifest check | Right coordinator key, valid signature, signed after the cutoff, cutoff passed, day ≤ 24 hours, no repeated trips or stages, gates only at the trip's schools | `checkDayManifest` |
| Seal builder | Runs the validator's checks on each batch off chain: a batch the validator would refuse fails the whole van's transaction, so it is left out and sent to review. Then counts missing stages and mismatches with the same rule and gives the only datum the validator accepts | `packages/protocol/src/trip-seal.ts` |
| Registry read | Reads the registry from chain, so each key is checked against exactly what the seal transaction's reference inputs show | `src/chain-registry.ts` |
| Seal transaction | Skips trips already sealed, then mints one token per trip, each locked at the seal address with its datum; reference inputs are the registry outputs; signed by the coordinator key; valid from the cutoff | `src/seal-tx.ts` |
| Receipts root | Merkle root over each trip's receipts in byte order; `receiptInclusion` gives a family its path to the sealed root | `receiptsRoot`, `receiptInclusion` |

The applied script is in `preprod-plan.json` under `seal`: policy `05feef96…a19f`, address `addr_test1wqzlamuk8wagru8puquqng9yqu9cp2tshvvt95ecj0x6r8c0atrjq`. Its `coordinator` is the fixture coordinator key in `fixtures/keys.json` (TEST DATA ONLY); the same key signs the day manifest.

## Running the relayer

```sh
npm run seal:run                        # dry run on Lucid's emulator: registry plan, then the seal
npm run seal:run -- --preprod           # check the manifest and every batch against the live registry; submit nothing
npm run seal:run -- --preprod --yes     # submit the seal transaction to Preprod
```

To seal a real van day instead, export it from the coordinator after the cutoff (`POST /api/vans/:vanId/manifest`), then:

```sh
npm run seal:run -- --van van-1              # dry run on Lucid's emulator: the real validator seals the day
npm run seal:run -- --van van-1 --preprod    # build the seals against the live registry; submit nothing
npm run seal:run -- --van van-1 --preprod --yes    # seal the day on Preprod and record each trip's seal on the coordinator
```

The day comes from the coordinator's latest export (`--api <url>`, default `PROOFPATH_API_URL` or `http://localhost:8787`; `--as <reviewer id>`, default `reviewer-1`), or from a saved export with `--day-file <path>`.

First it checks the export can be sealed: the right van, signed by the coordinator key the seal script expects, signed after a cutoff that has passed, and evidence that follows the manifest's trips in order (`src/coordinator-day.ts`). It lists every reason it can't. Then it builds each trip's seal with the same `buildTripSeal` as the rehearsal. A gate batch the validator would refuse is left out of the seal and listed for review, with its trip, phase, school and the reasons in plain words.

With `--yes`, it seals every trip not sealed yet in one transaction, waits until each new seal shows on Preprod with exactly its datum, then records every sealed trip on the coordinator as a reviewer (`POST /api/trips/:tripId/seals/record`: transaction hash, seal policy, address and token), so the seal view and the audit pages name the Cardano transaction. The coordinator fills in the outcome, faults and receipts root from its own view of the trip, so the relayer compares each answer with the datum it sealed and says where they differ (the chain is what counts). If recording fails after the seal landed, run the same command again: it seals nothing twice and records the same transactions. The emulator dry run never records anything.

A seal can only be made within a day of its cutoff, so the runs seal a **rehearsal day** (`src/rehearsal.ts`) signed fresh by the fixture devices, with the cutoff two minutes before the run. It has three trips for van-1, one per outcome:

| Trip | Evidence | Outcome |
|---|---|---|
| 1 | H2 and H3 at school A, both sides see both children | `Complete` |
| 2 | H2 at school A, gate staff miss a child, so the roots differ | `Discrepancy` |
| 3 | H2 at school B matched, but one child's H4 never happened | `Incomplete` |

The emulator tests (`src/seal-tx.test.ts`) run the real validator: all three trips seal in one transaction with exactly the computed datums, a second run seals nothing twice, a relayer claiming `Complete` for all three is refused by the script, and a manifest before its cutoff is refused. `src/coordinator-e2e.test.ts` runs the relayer against a real coordinator in memory: the fixture phones play a clean day (H1 to H4 for all four children) through the coordinator's routes, the coordinator exports its signed day after the cutoff, the relayer loads it over the coordinator's HTTP routes, seals it as `Complete` on the emulator and records it back, and a guardian's receipts check against the root that was sealed.

A submitted run waits until every seal shows on Preprod with its datum, then writes `preprod-seal-run.json`: the transaction hash, each trip's reference, outcome and receipts root, the manifest digest, and the Midnight pass issue and spend transaction ids copied from `contracts/compact/preprod-run.json`, so one record names both networks' receipts. Each seal locks about 2 tADA with its token, for good.

If a submitted run stops before writing the record (it happened once: Lucid 0.8.9 can't decode Koios's reply while waiting for the transaction, after it has already landed), rebuild the record from the chain:

```sh
npm run seal:run -- --recover <txHash>
```

It reads the day start from the on-chain datum, rebuilds the same rehearsal day, and writes the record only if every seal came from that transaction with exactly the rebuilt datum.

## The Preprod seals (2 Dec 2026)

One transaction, `56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff`, sealed van-1's rehearsal day (cutoff 07:39:38 UTC) at `addr_test1wqzlamuk8wagru8puquqng9yqu9cp2tshvvt95ecj0x6r8c0atrjq`. It ran the trip-seal validator on Preprod against the live registry through reference inputs.

| Trip | Outcome | Faults | Seal token (after policy `05feef96…a19f`) |
|---|---|---|---|
| `rehearsal-20261202T0739-1` | `Complete` | none | `d3c2b4f4…d06c` |
| `rehearsal-20261202T0739-2` | `Discrepancy` | mismatch | `d3c80c3e…2138` |
| `rehearsal-20261202T0739-3` | `Incomplete` | missing required | `f0bf465a…6011` |

`preprod-seal-run.json` holds the full trip references, receipts roots, the manifest digest and the Midnight pass issue and spend transaction ids. The run used about 7.3 tADA, about 6 of it locked with the three seals for good. The Midnight ids are copied from the Midnight run; `npm run preprod:receipts -w @proofpath/collector` confirms each one on Midnight Preprod's own indexer and records what it returns in `contracts/compact/preprod-receipts.json` (all five confirmed on 7 Dec).

## A coordinator day on Preprod (7 Dec 2026)

The first seal of a day the coordinator itself recorded, not a rehearsal. A coordinator ran on a copy of `fixtures/seed.json` whose one trip had a dated id, `trip-20261207-1`, and a fresh salt, so `trip-demo-1`'s seal token stays free for the demo day. The fixture phones (`driver-1`, `gate-a`, `gate-b`, `guardian-1`, `guardian-2`) committed H1, H2 and H3 at both schools, and H4, for all four children, live through the coordinator's routes. After the cutoff the coordinator signed and exported the day, and `npm run seal:run -- --van van-1 --preprod --yes` sealed it:

| Trip | Outcome | Gate batches | Transaction |
|---|---|---|---|
| `trip-20261207-1` | `Complete` | 4 sealed, 0 left out | `836ae250bfb6050e1300ac6d2d55d49d8e30eee7a88ddc3a14f8aed3e19cac88` (block 5500378) |

The relayer then recorded the seal on the coordinator, and the coordinator's view agreed with the seal on the trip reference, outcome, faults and receipts root. Checked afterwards straight from Preprod (Koios): the one output at the seal address holds the token named by the coordinator's trip reference, with outcome `Complete`, no faults, 4 gate batches and receipts root `e6643295…`, and all six of guardian-1's receipts check against that on-chain root. The transaction cost 1.15 tADA in fees, and about 2.9 tADA is locked with the seal for good.

The API publishes the registry (address, script hash, each issuer's policy id) and the trip seal (policy, address, coordinator key hash and this rehearsal day) in `CHAIN_DEPLOYMENTS`, served at `GET /api/contracts` under `deployments.cardano`. A test checks them against `preprod-plan.json`, `preprod-run.json` and `preprod-seal-run.json`, so rerun it after any new Preprod run.
