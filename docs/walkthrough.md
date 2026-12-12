# End-to-end walkthrough (29 Nov)

Danula's 29 Nov task: run both routes with two real phones on the released
revision, record the holder and receipt at every stop, and hand over a demo
that can be reset and repeated. Fill in the **Result** columns while you run
it; anything that fails goes to the team as an issue before release.

Everything here runs on **HTTPS staging** (`staging/README.md`): the built app
served by the coordinator at `PUBLIC_ORIGIN`, from a committed revision. No dev
server, no dev-only Copy / Paste code buttons, no browser flags. If a step only
works with one of those, it fails.

To practise on your own PC first, see [Local practice runs](#local-practice-runs).
Those runs give you logs to check against, but they don't go in the Results
table.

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
   screen. Stay in Developer mode for the whole run: it lists every account
   (**Switch Account**), opens the signed-in account's own page (**Role
   View**), shows receipts and keys, and has the **Checks**, **Issuer**,
   **Log** and **Device** tabs. The page is secure, so the camera, the
   PIN-protected key, the service worker and push all work; every handover is
   scanned by QR.
4. On each phone, for each account it will use: sign in, **Device** → **Set
   PIN**, and **Unlock** it if it shows Locked. For a driver or gate account,
   give the phone its credential next (**Issuer** tab → issuer key from
   `fixtures/keys.json` → **Use This Phone's Key** → **Sign and Issue**):
   linking is refused until that's done. Then **Device** → **Link This
   Phone**. A new store means new registrations, so this is repeated every run.
5. On every phone, for each account, clear the old log: **Log** → *Clear*.

**Reset** = steps 1 to 5 with the next run number. Never delete or reuse a
store file to reset: a fresh trip keeps each run's seal separate.

At every stop below, on the phone named in **Snapshot**, open
the **Log** tab, type the **Stop Label** and tap **Snapshot**. At the end,
**Export .md** for each account on each phone and attach the files here.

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
| 10 | Close route | driver-1 → **Empty Van Check** → **Finish Route** | — | trip closed, van empty | `route closed` (A) | |

Check on the way: every child reads **Sent** after its stop (driver and gate:
**Sending**; guardian: **History**); the saved handover shows the same receipt
on both phones. For the receipt, open `/#/records` on the app's address while
in Developer mode and tap the **?** on the handover (**Handover Details**).

## 2. Disputed route

Reset first (section 0, next run number), then run H1 and H2 as above unless
the row says otherwise.

| # | Case | What to do | What must happen | Result |
|---|---|---|---|---|
| 1 | School pickup | guardian-1 invites collector-1 for Child 1 at the **school A gate**; collector accepts and sets a PIN; guardian checks the **match code** in person and taps **Approve**; collector waits until the pass shows **Ready**; at the gate gate-a releases Child 1, collector-1 shows the pass offer | Only collector-1's pass is accepted (a different phone or a reused pass is refused); Child 1 → collector; H3 no longer lists Child 1 | |
| 2 | Home-stop pickup | guardian-2 invites collector-1 for Child 3 at the **home stop**; same approval; at H4 driver-1 releases Child 3 to the collector after the live pass check | Child 3 → collector; guardian-2's own H4 is not offered for Child 3 | |
| 3 | Missing rider | at H2 school B, gate-b ticks Child 3 and 4, driver-1 ticks only Child 3 | Child 4 stays with the driver; a gate mismatch case opens; reviewer-1 → **Trip Records** → **Gate Lists** shows "giver only / receiver only" for Child 4 | |
| 4 | Blocked sweep | driver-1 tries to close the route (**Empty Van Check** → **Finish Route**) while Child 4 is still on the van | the close is refused and the check lists Child 4 as **On Van**; a case or alarm is raised | |
| 5 | Resolution | reviewer-1 opens the case (**Open Cases**), checks both sides (**Who Was Involved**), picks **School** under **Who Has The Child Now?**, fills in **What Happened** ("Child 4 handed to school B office") and signs with **Close Case** | guardian-2's page shows **Resolved** under Child 4, with the reviewer's key | |
| 6 | Weak SMS evidence | at H4 for guardian-1, driver-1 opens **Can't Scan? Use A Text Code** → **Guardian Can't Scan? Use an SMS Code (H4)** | the handover is recorded as SMS code (weaker); it appears in reviewer-1 → **Trip Records** under **Text Code Handovers** | |

## 3. Offline recovery

| # | What to do | What must happen | Result |
|---|---|---|---|
| 1 | Put phone A (driver) in airplane mode, sign an H2 batch with gate staff by QR | **Waiting To Send** shows **Offline** and 1 handover saved on this phone; its **History** button shows the handover as **Not Sent Yet** | |
| 2 | Close the app, reopen it still offline | the app opens from the phone (service worker); the pair is still there | |
| 3 | Turn the network back on | the outbox sends by itself; the child turns **Sent** under **Sending** | |
| 4 | Send the same batch twice: in row 1 the gate phone stays online, so it sends its copy of the H2 batch at once; in row 3 phone A's outbox sends its own copy. (**Send again** only shows on pairs not sent yet, so it can't resend a recorded pair.) After row 3, check phone A and the guardian of the children in the batch | on phone A, **History** shows the pair as **Sent** (not **Not Sent Yet** or **Needs Checking**); on the guardian's page, each child in the batch has only one **School Arrival** under **Today's Timeline** | |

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
6. **Both network receipts:** reviewer-1 → *Trip Records* for the day's trip →
   *Live Transactions* (Developer mode only): the Cardano seal read from the
   chain at the pinned seal address (cardanoscan link) and the Midnight
   contract and issue / spend transaction ids.
7. **Seal outcomes:** the day's trip with its outcome (*Trip Records* shows
   `Complete` as **All Good**, `Discrepancy` as **Problem Found** and
   `Incomplete` as **Something Missing**), next to the earlier Preprod seals:
   the rehearsal day with one trip of each outcome
   (`contracts/deploy/preprod-seal-run.json`) and
   `trip-20261207-1` (`Complete`, `contracts/deploy/README.md`).
   `npm run deploy:check` reads every recorded seal back from the chain.
8. **Family receipt inclusion:** guardian → *History* → *Is Today's Record
   Safe?* → *Check Now* on the day's trip: **All Safe**, with every receipt
   **Included** against the root read from Cardano.
9. **SMS acknowledgement:** open the alert SMS link (`/ack?alertId=…&token=…`),
   tap **Confirm Alert Seen**; the alarm stops escalating.
10. **Offline recovery:** section 3, rows 1–3.

Anything not live on the day (an undelivered SMS channel, a seal still
pending, a missing receipt) is labelled as such in the demo, as the plan's
fallback says.

## Local practice runs

Sections 1 to 3 run on your own PC with no `.env` secrets: the same app and
coordinator, on the seeded test accounts, with collector passes proved by the
local adapter instead of Midnight Preprod and SMS in mock mode. Use it to
rehearse the routes and catch bugs before the staging run. A quick tunnel
gives the phones a real `https://` address, so the camera, the phone key and
offline mode work as on staging, with no browser flags.

**What it can't do.** No real Midnight pass (disputed row 1 passes on the
local adapter only), no Cardano seal or `deploy:phones` (section 4 steps 3 to
8), and no live SMS (disputed row 6 and section 4 step 9 stay blocked). Those
need the staging PC's `.env`; never copy it, since it holds the wallet seed.

Once, on your PC (PowerShell, Node 22 or later):

1. Install the tunnel client: `winget install --id Cloudflare.cloudflared`.
2. In the repo, get the latest `main` and its packages: `git pull`, then
   `npm install`.
3. Compile the collector contract, which the local pass proofs run on:
   `npm run compact:compile -- --skip-zk`. Compact only runs on Linux and
   macOS, so on Windows the script runs it inside WSL: install WSL first
   (`wsl --install`), then the pinned Compact toolchain inside it as in
   `contracts/compact/README.md`. The output (`contracts/compact/managed/`)
   is git-ignored, so compile again after a pull that changes the contract.

Each run, from the repo root:

1. Make the run's trip, as on staging but on your PC. Use `local` in your own
   note of the run, since the trip id looks the same:
   `node --import tsx staging/dated-seed.ts 2026-12-09 1`.
   It prints two lines, `FIXTURES_PATH=…` and `STORE_FILE=…`. Put both in a
   `.env` file at the repo root (create it if needed, it's git-ignored),
   replacing any earlier ones. They are the only lines it needs.
2. Build the app: `npm run build`.
3. Start the coordinator, which serves the built app on port 8787, and leave
   it running: `npm run start -w @proofpath/api`. It prints
   `pass proofs: local adapter`. If it prints `pass proofs: not attached`
   instead, the contract isn't compiled (once-step 3): stop it, compile, and
   start it again.
4. In a second window, start the tunnel and leave it running:
   `cloudflared tunnel --url http://localhost:8787`. Copy the
   `https://….trycloudflare.com` address it prints.
5. Both phones open that address. Then setup steps 4 and 5 from section 0
   (**Device**, **Issuer** with the keys from `fixtures/keys.json`,
   **Log** → *Clear*). Skip `deploy:phones`: nothing is sealed locally.
6. Run sections 1, 2 and 3 as written, with the same snapshots.
7. Export the log on each phone and save it as
   `docs/walkthrough-logs/local-<trip>-<phone>.md`.

**Reset** = a new run number in step 1, the two new lines in `.env`, then stop
the coordinator (Ctrl+C) and start it again (step 3). The tunnel can stay
running and keeps its address. The new store means setting up the phones'
keys again. The tunnel address changes whenever `cloudflared` restarts, and a
new address is a new site to the phone: set the keys up again there too.

**Recording.** Note each practice run in the table below, with the revision
(`git rev-parse --short HEAD`), not in Results. A row that fails locally will
most likely fail on staging too: report it the same way (see the run sheet),
and say it was a local run.

| Date | Revision | Trip | Sections run | Passed | Failed | Notes / issue links |
|---|---|---|---|---|---|---|
| 2026-12-08 | 215ba0b | trip-20261208-3 (local) | 1. Normal route | not checkable | — | The handovers went through, but only 2 of 10 snapshots were taken, both unlabelled ("Stop 1"), and phone B's log came from reviewer-1 after the route closed, so rows 2–8 and 10 can't be checked from the logs. Superseded by the trip-20261210-4 run below. Logs: `docs/walkthrough-logs/local-trip-20261208-3-phone-a.md`, `…-phone-b.md` |
| 2026-12-10 | 7bcc504 | trip-20261210-4 (local) | 1. Normal route | 10 (rows 1–10) | 0 | Laptop on Wi-Fi as phone B, one Chrome profile per account, phone on mobile data as phone A (driver-1), over a quick tunnel. Each snapshot taken on the account that did the stop: 8 of 9 taken. Row 2's (`after H1 home:guardian-2`) was missed; its handover showed COMMITTED, last H1, on guardian-2, and Child 3, 4 are with school B in the next snapshot. Row 6's label was typed `after H3 School A`. Row 5: each gate's log lists only its own children. Receipts agree across the logs: the guardians' H4 receipts are the driver's `route closed` ones. Route closed 18:04. An attempt the night before (trip-20261210-1) stopped at row 2 with "H1 refused: No active enrolled guardian account matches key 2439190b…" while guardian-2's screen also showed CUSTODY MOVED; most likely guardian-2's key wasn't registered on that trip's new store. Logs: `docs/walkthrough-logs/local-trip-20261210-4-{driver-1,gate-a,gate-b,guardian-1,guardian-2}.md` |
| 2026-12-10 | 5d6e5ba | trip-20261210-6 (local) | 3. Offline recovery (after H1 at both homes) | 2 (rows 1, 3); row 4 not run | 1 (row 2) | Phone A (driver) offline for H2 at school A, gate-a online. Row 1: outbox OFFLINE, 1 waiting. Row 2 failed (21:36): reopened offline, the page stayed blank white; after one more online reload it did open offline (21:52), so the service worker only has the app's script after the second online load. Offline the app also couldn't load the account list ("Could not load accounts: Failed to fetch"), so it showed Sign In and My Records couldn't be opened. Row 3: back online, the outbox sent the pair by itself (21:45), 4 committed, 0 disputed. Row 4 not run: **Send again** only shows on pairs not sent yet, so it can't be pressed once the pair is recorded. The step is changed in section 3 above (both phones send their copy of the batch, checked on phone A's History and the guardian's timeline), to run on the next trip. Disputed row 3 was also tried here but the driver ticked both children; redone on trip-20261210-7. Seen on trip-20261210-5 (18:44): the Sync status card kept a refused H1 as DISPUTED after the same H1 was recorded on a new pair (the guardian's key hadn't been registered on that trip's new store). Rows 1 and 3 were read off phone A's screen: no snapshot was taken on phone A during these rows. The first entry of `local-trip-20261210-6-7-driver-1.md` is the disputed row 3 attempt on this trip, not the offline run. Logs: `docs/walkthrough-logs/local-trip-20261210-6-gate-a.md` |
| 2026-12-10 | 5d6e5ba | trip-20261210-7 (local) | 2. Disputed route, rows 3–5 (after H1 at home:guardian-2) | 2 (rows 3, 5); row 4 see notes | 0 | Row 3: gate-b ticked Child 3, 4, the driver only Child 3: Child 3 moved, Child 4 stayed with the driver, case-0001 opened with a Tier 2 alert, and Trip audit shows Child 4 as "receiver only". Row 4: the sweep showed "1 STILL ON VAN: Test Child 4" and "the route cannot close" (23:20 screenshot); the close button wasn't pressed while blocked and no row 4 snapshot was taken; after the resolution the route closed (snapshot `route closed after resolution`). Row 5: reviewer-1 signed the resolution (23:29, "Child 4 handed to school B office"); guardian-2's timeline shows RESOLVED with the reviewer's key. Finding: after the resolution Child 4 reads "school (driver-1)" and guardian-2's card says "With: driver-1", so the resolution sets the holder to school but keeps driver-1 as the last holder. Rows 1, 2 (pass proofs not attached locally) and 6 (needs live SMS) blocked locally. Logs: `docs/walkthrough-logs/local-trip-20261210-7-guardian-2.md`, last two entries of `local-trip-20261210-6-7-driver-1.md` |

## Results

| Section | Revision | Trip | Passed | Failed | Notes / issue links |
|---|---|---|---|---|---|
| 1. Normal route | | | | | |
| 2. Disputed route | | | | | |
| 3. Offline recovery | | | | | |
| 4. Demo handoff | | | | | |

Exported walkthrough logs: _attach the `walkthrough-*.md` files from each phone here._