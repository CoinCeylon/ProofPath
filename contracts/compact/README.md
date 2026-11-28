# Midnight contract (Compact)

The one-time collector credential on Midnight Preprod. Owner: Janitha.

The collector proves: "I know the secret for a credential committed in the authorised-collector set of this trip's current plan version, and the one-time tag derived from my secret, this trip and this plan version has not been used."

| Piece | Plan day |
|---|---|
| Plan and pass commitments, one-time tag circuit, deploy to Preprod | 26 Nov |
| Confirmation worker, proof preparation, ready pass | 27 Nov |

### Collector contract (in progress)

| Step | What | Status |
|---|---|---|
| M1 | `src/collector.compact`: ledger, `publishPlan`, `collect`, pure helpers | Done, compiles with 0.36.1 |
| M2 | Simulator tests in TypeScript against the compiled contract, and the collector-set helper | Done (11 tests) |
| M3 | Full compile with proving keys; coordinator API for passes and plans | Done (4 tests) |
| M4 | Deploy to Preprod, publish the address in the API fixtures | Done 28 Nov: deployed with a plan and one real pickup (see below); the address is in the API fixtures (`CHAIN_DEPLOYMENTS`, served at `GET /api/contracts`) |

**How it works.** A guardian names a collector by giving them a *pass*: a random 32-byte secret. Only the *pass commitment* `passCommitment(secret)` goes into the plan's collector set. For each trip the coordinator publishes, with `publishPlan`, the current plan version, a *plan commitment* to the plan's contents (kept off chain) and the Merkle root of the collector set. Only the coordinator can publish (`coordinator` holds the hash of its secret), and a trip's version only goes up.

At pickup, `collect(trip, version)` proves the collector's pass is in the current version's set without revealing which one, then publishes and records the *one-time tag* `oneTimeTag(secret, trip, version)`:

- a second use of the same pass (a screenshot) repeats the tag and fails;
- a pass from a superseded plan fails, because the version is no longer current;
- tags differ per trip and version, so pickups can't be linked across days.

| Ledger | Holds |
|---|---|
| `coordinator` | Hash of the coordinator's secret |
| `plans` | Per trip (32-byte id): `{ version, planCommitment, collectorsRoot }` |
| `usedTags` | Every one-time tag already used |

Collector sets hold up to 256 passes (Merkle depth 8). Hashes are domain-separated: `proofpath:coordinator:v1`, `proofpath:pass:v1`, `proofpath:tag:v1`.

### Compile

```sh
npm run compact:compile -- --skip-zk   # TypeScript and ZKIR only, a few seconds
npm run compact:compile                # with proving keys
```

On Windows the script runs the pinned compiler inside WSL. Output goes to `managed/collector` (git-ignored).

### Test

```sh
npm run check -w @proofpath/collector   # compile (no ZK keys), typecheck, run the tests
```

`src/simulator.ts` runs the compiled contract in the Compact runtime (`@midnight-ntwrk/compact-runtime` 0.21.0, pinned to match the compiler), exactly as a transaction runs before its proof is made. `src/collector-set.ts` builds a plan's collector set with the ledger's own Merkle tree and gives each collector their path. The tests check:

- only the coordinator publishes, and a trip's version only goes up;
- a pass in the current plan collects once and its tag is recorded;
- the same pass again (a screenshot) is refused;
- a pass removed in a new plan version is refused under both the old and the new version;
- a stranger is refused, whether borrowing someone's path or forging one;
- the same pass gives unlinkable tags on different trips and versions, and no secret or pass commitment ever reaches the ledger.

### Coordinator API (`src/coordinator.ts`)

| Function | Who | Does |
|---|---|---|
| `newPass()` | Collector's phone | A random secret and its pass commitment. Only the commitment leaves the phone. |
| `pickupTag(secret, tripId, version)` | Collector's phone | The tag `collect` will publish |
| `collectorWitness(secret, set)` | Collector's phone | The witnesses `collect` needs, with the pass's Merkle path |
| `tripKey(tripId)` | Both | The contract's 32-byte key for a trip id |
| `planCommitment(plan)` | Coordinator | BLAKE2b-256 over the plan's canonical bytes: trip, version, salt, and each collector's commitment, location and children. Order doesn't matter. The salt stops anyone confirming a guessed plan. |
| `preparePlan(plan)` | Coordinator | Everything `publishPlan` needs, plus the collector set for handing out paths |
| `passStatus(ledger, tripId, version, tag)` | Coordinator | `pending` (that version isn't on chain yet), `stale` (replaced by a newer version), `unused` or `used` |

The end-to-end test runs a plan change on the fixture trip: an aunt is named to collect child-3 at school B's gate, picks up once, can't pick up twice, then the guardian replaces her with the grandad in version 2, which makes her pass stale and his usable.

### Proving keys

`npm run compact:compile` (without `--skip-zk`) takes about 12 seconds and writes proving and verifier keys to `managed/collector/keys`: about 22 MB for `collect` and 11 MB for `publishPlan`, 2 KB per verifier key. The simulator runs the circuits without proving; real proofs come from the proof server in M4.

The tests skip when the contract hasn't been compiled, so the rest of the repo's tests run without the Compact toolchain.

## Setup

Pinned to Midnight's Preprod support matrix (ledger 9, checked 25 Nov 2026):

| Tool | Version |
|---|---|
| Compact devtools (`compact`) | 0.5.3 |
| Compact toolchain (`compact compile`) | 0.36.1 |
| Proof server image | `midnightntwrk/proof-server:9.0.2` |
| Network | Preprod |

Compact supports Linux and macOS only, so on Windows run it in WSL:

```sh
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/midnightntwrk/compact/releases/latest/download/compact-installer.sh | sh
source ~/.bashrc
compact update 0.36.1        # pin the toolchain; a bare `compact update` may pick a version Preprod doesn't run
compact compile --version    # 0.36.1
```

The proof server runs in Docker next to the coordinator and needs several GB of RAM. It has no authentication, so bind it to localhost only:

```powershell
docker run -d --name proof-server -p 127.0.0.1:6300:6300 midnightntwrk/proof-server:9.0.2
curl.exe http://localhost:6300/version   # 9.0.2
```

After a reboot, start it again with `docker start proof-server`.

Contract address (Preprod): `a0d469a4e49bcebe806ff05a3e040d4a93dd40655316584d9b93a03112ac8ddb`

## Preprod (M4)

Midnight's own Preprod endpoints were retired in October and November 2026; Preprod is reached through Blockfrost. Versions follow Midnight's support matrix for Preprod (ledger 9): Midnight.js 5.0.1, Wallet SDK 2.0.1, testkit-js 5.0.1, compact-runtime 0.21.0, proof server 9.0.2.

```sh
npm run compact:compile                                         # full build, with proving keys
npm run preprod -w @proofpath/collector -- --check              # node, indexer, proof server, wallet; submits nothing
npm run preprod -w @proofpath/collector -- --deploy             # everything before the first transaction; submits nothing
npm run preprod -w @proofpath/collector -- --deploy --yes       # deploy, publish a plan for trip-demo-1, one real pickup
```

`--deploy --yes` deploys the contract (once; a rerun reuses it), publishes the next plan version for `trip-demo-1` naming a fresh collector for child-3 at school B's gate, makes one real pickup (a zero-knowledge proof from the local proof server), and checks that using the same pass again is refused. It writes `preprod-run.json` with the contract address and transaction ids.

**Every run syncs the wallet from scratch, which takes about an hour.** The wallet's state stays in memory, so each `--check` or `--deploy` replays Preprod's ledger events: about 30 minutes for the shielded wallet (around 2.1 million zswap events) and an hour for tDUST. The tDUST time is already cut short. Preprod's early dust events are ledger-v8 bytes and the later ones ledger-v9, and Wallet SDK 2.0.1 normally replays all 1.86 million v8 dust events first, at about 45 a second (around 12 hours). `src/dust-timeline.ts` finds where the dust timeline reaches v9 so the dust wallet starts there. The SDK's own option for this (`skipLedgerV8DustHistory`) times out against Blockfrost and silently falls back to the full replay. So skip the separate `--check` and run `--deploy --yes` once.

**The collector contract is live on Preprod** at `a0d469a4e49bcebe806ff05a3e040d4a93dd40655316584d9b93a03112ac8ddb` (28 Nov). One run deployed it, published plan v1 for `trip-demo-1` naming a collector for child-3 at school B's gate, and made one real pickup: a zero-knowledge proof from the local proof server, with the one-time tag `d8582056…2e8a` now on the ledger. Using the same pass again was refused with "pass already used" before anything was submitted. `preprod-run.json` holds the transaction ids; explorers look transactions up by hash:

| Step | Block | Transaction hash |
|---|---|---|
| Deploy | 3613751 | `868273f6a531ddc37baa73b7026954e005571bd8ece857785d546b66e628b548` |
| `publishPlan` v1 | 3613755 | `c2994b2146a1ab716102c820d15d964eedb8818d3adb885a8e59f9d0f096ca14` |
| `collect` | 3613759 | `14805b575f641d88d25e60b1f3cd8972edece30c3d0773ed7f9bc2ebc2c7110c` |

A rerun reuses this contract and publishes the next plan version.

**Setup** (in the repo's `.env`, never committed; see `.env.example`):

| What | How |
|---|---|
| `MIDNIGHT_BLOCKFROST_PREPROD_PROJECT_ID` | A Blockfrost project for **Midnight Preprod** (id starts with `nightpreprod`), separate from the Cardano one |
| Wallet | `PREPROD_WALLET_SEED`, the same test-only wallet as the Cardano run. Turn on its Midnight account in Lace, get tNIGHT from https://midnight-tmnight-preprod.nethermind.dev/ for its `mn_addr_preprod…` address, then "Generate tDUST" |
| Proof server | Docker Desktop running, then `docker run -d --name proof-server -p 127.0.0.1:6300:6300 midnightntwrk/proof-server:9.0.2` (later: `docker start proof-server`) |

The coordinator secret is derived from the wallet seed, so there is no extra secret to keep. Private state (pass secrets) stays in memory only. testkit's info logs include the wallet's master seed, so the script only passes it warnings and errors; testkit still writes its own `logs/` (addresses and balances, no seed), which is git-ignored.
