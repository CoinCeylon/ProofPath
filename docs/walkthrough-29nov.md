# End-to-end walkthrough (29 Nov)

Danula's 29 Nov task: run both routes with two real phones on the released
revision, record the holder and receipt at every stop, and hand over a demo
that can be reset and repeated. Fill in the **Result** columns while you run
it; anything that fails goes to the team as an issue before release.

Everything here runs on **HTTPS staging** (`staging/README.md`): the built app
served by the coordinator at `PUBLIC_ORIGIN`, from a committed revision. No dev
server, no dev-only Copy / Paste code buttons, no browser flags. If a step only
works with one of those, it fails.

Accounts are the seeded demo accounts (`fixtures/seed.json`):
`guardian-1` (Child 1 and Child 2, school A), `guardian-2` (Child 3 and
Child 4, school B), `driver-1`, `gate-a`, `gate-b`, `collector-1`,
`reviewer-1`, all on van `van-1`.

## 0. Setup and reset

**One trip per run.** A trip can be sealed on Cardano only once, so every run
(each rehearsal, each reset, and the demo day) gets its own dated trip,
`trip-YYYYMMDD-N`, with a fresh salt. `trip-demo-1` from the plain seed is
never used, so it is never used up.

Once: staging is set up as in `staging/README.md` (tunnel, `.env` with
`PUBLIC_ORIGIN`, `STORE_SECRET`, push and SMS). For the seal step (section 4)
`.env` also needs `PREPROD_WALLET_SEED` with at least 20 tADA.

Each run, on the staging PC, from the repo root (PowerShell):

1. Make the run's trip. The date is the day you run it; the last number is the
   run of that day (1, then 2 for a reset, and so on):
   `node --import tsx staging/dated-seed.ts 2026-12-13 1`.
   It writes the trip to `~/.proofpath-staging` (outside the repo) and prints
   two lines, `FIXTURES_PATH=…` and `STORE_FILE=…`. Put both in `.env`,
   replacing any earlier ones. The new store file is empty, so the coordinator
   seeds it with this trip.
2. Restart staging on the committed revision: `.\staging\start.ps1 -Stop`, then
   `.\staging\start.ps1`. It refuses uncommitted changes, runs the tests,
   builds the app and waits for `PUBLIC_ORIGIN`. Write down the revision it
   prints (`coordinator up locally at <commit>`) in the Results table.
3. Two phones (A and B) open `PUBLIC_ORIGIN` (the `https://` address), with
   no red banner under the header, and pick **Developer** on the start
   screen. Developer mode lists every account and adds **Issuer Controls**,
   **Walkthrough** and **Phone Checks** to the menu. The page is secure, so
   the camera, the PIN-protected key, the service worker and push all work;
   every handover is scanned by QR.
4. On each phone, for each account it will use: sign in, **Device Setup** →
   set a PIN, register the key, unlock it. Driver and gate keys need their
   credential (**Issuer Controls**) before they can sign. A new store means
   new registrations, so this is repeated every run.
5. On every phone, clear the old log: **Walkthrough** → *Clear log*.

**Reset** = steps 1 to 5 with the next run number. Never delete or reuse a
store file to reset: a fresh trip keeps each run's seal separate.

At every stop below, on the phone named in **Snapshot**, open
**Walkthrough**, type the stop label and tap **Take snapshot**. At the end,
**Export log (.md)** on each phone and attach the files here.

## 1. Normal route: H1–H4, two school groups

| # | Stop | Phone A | Phone B | Expected after | Snapshot label | Result |
|---|---|---|---|---|---|---|
| 1 | H1 at home:guardian-1 | driver-1 shows offer | guardian-1 scans, shows return | Child 1, 2 → driver | `after H1 home:guardian-1` (A) | |
| 2 | H1 at home:guardian-2 | driver-1 shows offer | guardian-2 scans, shows return | Child 3, 4 → driver | `after H1 home:guardian-2` (A) | |
| 3 | H2 at school A | driver-1 scans gate offer | gate-a ticks Child 1, 2, shows offer | Child 1, 2 → school | `after H2 school A` (B) | |
| 4 | H2 at school B | driver-1 scans gate offer | gate-b ticks Child 3, 4, shows offer | Child 3, 4 → school | `after H2 school B` (B) | |
| 5 | Gate scope | — | gate-a's page lists only Child 1, 2; gate-b's only Child 3, 4 | each gate sees its own riders | — | |
| 6 | H3 at school A | driver-1 ticks, shows offer | gate-a scans | Child 1, 2 → driver | `after H3 school A` (A) | |
| 7 | H3 at school B | driver-1 ticks, shows offer | gate-b scans | Child 3, 4 → driver | `after H3 school B` (A) | |
| 8 | H4 at home:guardian-1 | driver-1 scans offer | guardian-1 shows offer | Child 1, 2 → guardian | `after H4 home:guardian-1` (B) | |
| 9 | H4 at home:guardian-2 | driver-1 scans offer | guardian-2 shows offer | Child 3, 4 → guardian | `after H4 home:guardian-2` (B) | |
| 10 | Close route | driver-1 → Sweep → sign close | — | trip closed, sweep empty | `route closed` (A) | |

Check on the way: every child's **Sync status** reads COMMITTED after its
stop; **My Records** on both phones lists the same receipt for each pair.

## 2. Disputed route

Reset first (section 0, next run number), then run H1 and H2 as above unless
the row says otherwise.

| # | Case | What to do | What must happen | Result |
|---|---|---|---|---|
| 1 | School pickup | guardian-1 invites collector-1 for Child 1 at the **school A gate**; collector accepts and sets a PIN; guardian checks the fingerprint in person and approves; collector waits for **Pass ready**; at the gate gate-a releases Child 1, collector-1 shows the pass offer | Only collector-1's pass is accepted (a different phone or a reused pass is refused); Child 1 → collector; H3 no longer lists Child 1 | |
| 2 | Home-stop pickup | guardian-2 invites collector-1 for Child 3 at the **home stop**; same approval; at H4 driver-1 releases Child 3 to the collector after the live pass check | Child 3 → collector; guardian-2's own H4 is not offered for Child 3 | |
| 3 | Missing rider | at H2 school B, gate-b ticks Child 3 and 4, driver-1 ticks only Child 3 | Child 4 stays with the driver; a gate mismatch case opens; Reviewer → Trip audit shows "giver only / receiver only" for Child 4 | |
| 4 | Blocked sweep | driver-1 tries to close the route while Child 4 is still on the van | the close is refused and the sweep lists Child 4; a case or alarm is raised | |
| 5 | Resolution | reviewer-1 opens the case, checks both claims side by side, signs a resolution ("Child 4 handed to school B office") | guardian-2's timeline for Child 4 shows RESOLVED with the reviewer's signature | |
| 6 | Weak SMS evidence | at H4 for guardian-1, driver-1 uses **Guardian can't scan? Use an SMS code** | the handover is recorded as SMS code (weaker); it appears under Weak attestations | |

## 3. Offline recovery

| # | What to do | What must happen | Result |
|---|---|---|---|
| 1 | Put phone A (driver) in airplane mode, sign an H2 batch with gate staff by QR | Outbox shows OFFLINE and 1 waiting; My Records shows ONLY ON THIS PHONE | |
| 2 | Close the app, reopen it still offline | the app opens from the phone (service worker); the pair is still there | |
| 3 | Turn the network back on | the outbox sends by itself; the child's sync status turns COMMITTED | |
| 4 | Send the same pair again (My Records → Send again) | the coordinator says it already had it; the child does not move twice | |

## 4. Demo handoff (from the released revision)

Demo day runs on its own trip, made that morning, and is sealed on Cardano
Preprod after its cutoff, before any receipt is shown.

1. **Fresh trip:** section 0 with that day's date and run 1. Record the
   revision `start.ps1` printed.
2. **The demo route:** section 1, rows 1 to 10 (add section 2 rows if the
   demo shows them; a missing rider or open case seals as `Discrepancy` or
   `Incomplete`, not `Complete`).
3. **Cutoff and export:** after the last handover (nothing is accepted after
   the cutoff), on the staging PC export the van's signed day as the reviewer.
   The cutoff is the moment of the export:
   `Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/api/vans/van-1/manifest -Headers @{ 'x-actor-id' = 'reviewer-1' } -ContentType 'application/json' -Body '{}'`
4. **Seal check (submits nothing):**
   `npm run seal:run -- --van van-1 --preprod`.
   It must list the day's trip with the expected outcome and **0 gate batches
   left out**. A batch left out because its key "had no live credential" means
   that phone's key is not in the Cardano registry: the seal would not be
   `Complete`. Stop, run `npm run deploy:phones -- --yes` to put the phones'
   credentials on Preprod (`contracts/deploy/README.md`), and repeat this
   check. Better: run it once in setup, after every phone has its credential.
5. **Seal:** `npm run seal:run -- --van van-1 --preprod --yes`, within a day
   of the cutoff. It seals the trip once, waits until the seal shows on
   Preprod with its datum and records it on the coordinator. If it stops after
   the seal landed, run the same command again: it never seals twice.
6. **Both network receipts:** Reviewer → Trip audit for the day's trip →
   *Live transactions*: the Cardano seal read from the chain at the pinned
   seal address (cardanoscan link) and the Midnight contract and issue /
   spend transaction ids.
7. **Seal outcomes:** the day's trip with its outcome, next to the earlier
   Preprod seals: the rehearsal day with one trip of each outcome (`Complete`,
   `Discrepancy`, `Incomplete`, `contracts/deploy/preprod-seal-run.json`) and
   `trip-20261207-1` (`Complete`, `contracts/deploy/README.md`).
   `npm run deploy:check` reads every recorded seal back from the chain.
8. **Family receipt inclusion:** Guardian → *Check my receipts* on the day's
   trip: ALL INCLUDED against the root read from Cardano.
9. **SMS acknowledgement:** open the alert SMS link (`/ack?alertId=…&token=…`),
   tap Confirm; the alarm stops escalating.
10. **Offline recovery:** section 3, rows 1–3.

Anything not live on the day (an undelivered SMS channel, a seal still
pending, a missing receipt) is labelled as such in the demo, as the plan's
fallback says.

## Results

| Section | Revision | Trip | Passed | Failed | Notes / issue links |
|---|---|---|---|---|---|
| 1. Normal route | | | | | |
| 2. Disputed route | | | | | |
| 3. Offline recovery | | | | | |
| 4. Demo handoff | | | | | |

Exported walkthrough logs: _attach the `walkthrough-*.md` files from each phone here._