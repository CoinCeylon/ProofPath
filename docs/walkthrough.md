# Walkthrough

How to run ProofPath end to end with two real devices: a normal school day, the
cases where something goes wrong, and the daily seal on Cardano.

The demo accounts come from `fixtures/seed.json` and are made up: `guardian-1`
(Child 1 and 2, school A), `guardian-2` (Child 3 and 4, school B), `driver-1`,
`gate-a`, `gate-b`, `collector-1` and the safeguarding reviewer `reviewer-1`,
all on van `van-1`.

You need two devices with cameras, because every handover is two people scanning
each other's codes. A phone for the driver and a laptop for everyone else works
well, since the driver is in every van handover.

**One browser, one account.** A browser holds one signing key, and a key belongs
to one account. Use a separate browser profile for each account on the same
computer. Linking an account in a second browser unlinks the first.

## 1. Setup

### Start the app on your computer

This needs no keys or accounts. Collector passes run on the compiled Midnight
contract in memory, and SMS is simulated. From the repo root, with Node.js 22 or
later:

1. Install the packages: `npm ci`.
2. Compile the collector contract: `npm run compact:compile -- --skip-zk`. The
   Compact compiler runs on Linux and macOS; on Windows the script uses WSL (see
   `contracts/compact/README.md`). Without this step everything works except
   collector passes.
3. Make a fresh trip: `node --import tsx staging/dated-seed.ts`. Put the two
   lines it prints (`FIXTURES_PATH=…` and `STORE_FILE=…`) in a `.env` file at the
   repo root.
4. Build the app and start it: `npm run build`, then
   `npm run start -w @proofpath/api`. It prints `pass proofs: local adapter`.
5. Phones need an `https://` address for the camera and the signing key. Install
   `cloudflared`, run `cloudflared tunnel --url http://localhost:8787` in a
   second terminal, and open the `https://….trycloudflare.com` address it prints
   on both devices.

To host it on a fixed address with real Midnight proofs, push and SMS, follow
`staging/README.md` instead.

### Set up each account

Pick **Developer** on the start screen and stay in Developer mode: it lists every
account (**Switch Account**), opens the signed-in account's own page (**Role
View**) and shows receipts and keys.

1. Sign in, then **Device** → **Set PIN**.
2. Drivers and gate staff need approval first. Open the **Issuer** tab, enter the
   issuer's test key from `fixtures/keys.json` (`operator-1` for the driver,
   `school-a` or `school-b` for the gates), then **Use This Phone's Key** →
   **Sign and Issue**.
3. **Device** → **Link This Phone**.

**Start over** at any time with a new trip: run `dated-seed.ts` again with the
next run number (for example `2026-12-14 2`), replace the two lines in `.env`,
and restart the server. The new trip has an empty store, so link the accounts
again.

**Keep a record.** After a stop, the **Log** tab can take a labelled
**Snapshot** of who has each child and the last receipt, and **Export .md** saves
them. The snapshot labels below are suggestions.

## 2. Normal route: two homes, two schools

| # | Stop | Phone A | Phone B | Expected after | Snapshot label |
|---|---|---|---|---|---|
| 1 | H1 at home:guardian-1 | driver-1 shows offer | guardian-1 scans, shows return | Child 1, 2 → driver | `after H1 home:guardian-1` (A) |
| 2 | H1 at home:guardian-2 | driver-1 shows offer | guardian-2 scans, shows return | Child 3, 4 → driver | `after H1 home:guardian-2` (A) |
| 3 | H2 at school A | driver-1 scans gate offer | gate-a ticks Child 1, 2, shows offer | Child 1, 2 → school | `after H2 school A` (B) |
| 4 | H2 at school B | driver-1 scans gate offer | gate-b ticks Child 3, 4, shows offer | Child 3, 4 → school | `after H2 school B` (B) |
| 5 | Gate scope | — | gate-a's page lists only Child 1, 2; gate-b's only Child 3, 4 | each gate sees its own riders | — |
| 6 | H3 at school A | driver-1 ticks, shows offer | gate-a scans | Child 1, 2 → driver | `after H3 school A` (A) |
| 7 | H3 at school B | driver-1 ticks, shows offer | gate-b scans | Child 3, 4 → driver | `after H3 school B` (A) |
| 8 | H4 at home:guardian-1 | driver-1 scans offer | guardian-1 shows offer | Child 1, 2 → guardian | `after H4 home:guardian-1` (B) |
| 9 | H4 at home:guardian-2 | driver-1 scans offer | guardian-2 shows offer | Child 3, 4 → guardian | `after H4 home:guardian-2` (B) |
| 10 | Close route | driver-1 → **Empty Van Check** → **Finish Route** | — | trip closed, van empty | `route closed` (A) |

Check on the way: every child reads **Sent** after its stop (driver and gate:
**Sending**; guardian: **History**); the saved handover shows the same receipt
on both phones. For the receipt, open `/#/records` on the app's address while
in Developer mode and tap the **?** on the handover (**Handover Details**).

## 3. Disputed route

Start a fresh trip first, then run H1 and H2 as above unless the row says
otherwise.

| # | Case | What to do | What must happen |
|---|---|---|---|
| 1 | School pickup | guardian-1 invites collector-1 for Child 1 at the **school A gate**; collector accepts and sets a PIN; guardian checks the **match code** in person and taps **Approve**; collector waits until the pass shows **Ready**; at the gate gate-a releases Child 1, collector-1 shows the pass offer | Only collector-1's pass is accepted (a different phone or a reused pass is refused); Child 1 → collector; H3 no longer lists Child 1 |
| 2 | Home-stop pickup | guardian-2 invites collector-1 for Child 3 at the **home stop**; same approval; at H4 driver-1 releases Child 3 to the collector after the live pass check | Child 3 → collector; guardian-2's own H4 is not offered for Child 3 |
| 3 | Missing rider | at H2 school B, gate-b ticks Child 3 and 4, driver-1 ticks only Child 3 | Child 4 stays with the driver; a gate mismatch case opens; reviewer-1 → **Trip Records** → **Gate Lists** shows "giver only / receiver only" for Child 4 |
| 4 | Blocked sweep | driver-1 tries to close the route (**Empty Van Check** → **Finish Route**) while Child 4 is still on the van | the close is refused and the check lists Child 4 as **On Van**; a case or alarm is raised |
| 5 | Resolution | reviewer-1 opens the case (**Open Cases**), checks both sides (**Who Was Involved**), picks **School** under **Who Has The Child Now?**, fills in **What Happened** ("Child 4 handed to school B office") and signs with **Close Case** | guardian-2's page shows **Resolved** under Child 4, with the reviewer's key |
| 6 | Weak SMS evidence | at H4 for guardian-1, driver-1 opens **Can't Scan? Use A Text Code** → **Guardian Can't Scan? Use an SMS Code (H4)** | the handover is recorded as SMS code (weaker); it appears in reviewer-1 → **Trip Records** under **Text Code Handovers** |

## 4. Offline recovery

| # | What to do | What must happen |
|---|---|---|
| 1 | Put phone A (driver) in airplane mode, sign an H2 batch with gate staff by QR | **Waiting To Send** shows **Offline** and 1 handover saved on this phone; its **History** button shows the handover as **Not Sent Yet** |
| 2 | Close the app, reopen it still offline | the app opens from the phone (service worker); the pair is still there |
| 3 | Turn the network back on | the outbox sends by itself; the child turns **Sent** under **Sending** |
| 4 | Send the same batch twice: in row 1 the gate phone stays online, so it sends its copy of the H2 batch at once; in row 3 phone A's outbox sends its own copy. (**Send again** only shows on pairs not sent yet, so it can't resend a recorded pair.) After row 3, check phone A and the guardian of the children in the batch | on phone A, **History** shows the pair as **Sent** (not **Not Sent Yet** or **Needs Checking**); on the guardian's page, each child in the batch has only one **School Arrival** under **Today's Timeline** |

## 5. Seal the day on Cardano

This part needs a hosted setup with `PREPROD_WALLET_SEED` in `.env` (at least
20 tADA), a fresh trip, and a finished normal route.

1. **Cutoff and export:** after the last handover (nothing is accepted after
   the cutoff), export the van's signed day as the reviewer.
   The cutoff is the moment of the export:
   `Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/api/vans/van-1/manifest -Headers @{ 'x-actor-id' = 'reviewer-1' } -ContentType 'application/json' -Body '{}'`
2. **Seal check (submits nothing):**
   `npm run seal:run -- --van van-1 --preprod`.
   It must list the day's trip with the expected outcome and **0 gate batches
   left out**. A batch left out because its key "had no live credential" means
   that phone's key is not in the Cardano registry: the seal would not be
   `Complete`. Stop, run `npm run deploy:phones -- --yes` to put the phones'
   credentials on Preprod (`contracts/deploy/README.md`), and repeat this
   check. Better: run it once in setup, after every phone has its credential.
3. **Seal:** `npm run seal:run -- --van van-1 --preprod --yes`, within a day
   of the cutoff. It seals the trip once, waits until the seal shows on
   Preprod with its datum and records it on the coordinator. If it stops after
   the seal landed, run the same command again: it never seals twice.
4. **Both network receipts:** reviewer-1 → *Trip Records* for the day's trip →
   *Live Transactions* (Developer mode only): the Cardano seal read from the
   chain at the pinned seal address (cardanoscan link) and the Midnight
   contract and issue / spend transaction ids.
5. **Seal outcomes:** the day's trip with its outcome (*Trip Records* shows
   `Complete` as **All Good**, `Discrepancy` as **Problem Found** and
   `Incomplete` as **Something Missing**), next to the earlier Preprod seals:
   the rehearsal day with one trip of each outcome
   (`contracts/deploy/preprod-seal-run.json`) and
   `trip-20261207-1` (`Complete`, `contracts/deploy/README.md`).
   `npm run deploy:check` reads every recorded seal back from the chain.
6. **Family receipt inclusion:** guardian → *History* → *Is Today's Record
   Safe?* → *Check Now* on the day's trip: **All Safe**, with every receipt
   **Included** against the root read from Cardano.
