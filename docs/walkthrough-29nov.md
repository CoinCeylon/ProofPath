# End-to-end walkthrough (29 Nov)

Danula's 29 Nov task: run both routes with two real phones on the released
revision, record the holder and receipt at every stop, and hand over a demo
that can be reset and repeated. Fill in the **Result** columns while you run
it; anything that fails goes to the team as an issue before release.

Accounts are the seeded demo accounts (`fixtures/seed.json`):
`guardian-1` (Child 1 and Child 2, school A), `guardian-2` (Child 3 and
Child 4, school B), `driver-1`, `gate-a`, `gate-b`, `collector-1`,
`reviewer-1`. Trip: `trip-demo-1` (Van 01, schools A and B).

## 0. Setup and reset

1. Stop the coordinator. To reset the seeded trips, delete
   `services/api/trip-store.enc.db` (the coordinator re-creates it from the
   seed on start; the file is git-ignored). Then start both servers, the web
   one listening on the Wi-Fi so the phones can reach it:
   `npm run dev:api` and `npm run dev -w @proofpath/web -- --host`.
   Note the `Network: http://<pc-ip>:5173/` address Vite prints.
2. The app needs a **secure page** (HTTPS or `localhost`), not only for the
   camera: the PIN-protected key (WebCrypto), the service worker and the
   walkthrough log all refuse to run on a plain `http://` Wi-Fi address. On
   each Android phone, in Chrome open `chrome://flags`, find **Insecure
   origins treated as secure**, enter `http://<pc-ip>:5173`, set it to
   **Enabled** and tap **Relaunch**. iPhones have no such setting: use the PC
   instead (`http://localhost:5173`, one normal window and one Incognito
   window as the two phones).
3. Two phones (A and B) open the app and see **Coordinator OK**. If the
   camera still cannot scan, use the dev **Copy code / Paste code** buttons
   under each QR instead.
4. On each phone, for each account it will use: sign in, **Device Setup** →
   set a PIN, register the key, unlock it. Driver and gate keys need their
   credential (Issuer Controls) before they can sign.
5. On every phone, clear the old log: **Walkthrough** → *Clear log*.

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

Reset first (step 0), then run H1 and H2 as above unless the row says otherwise.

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
| 1 | Put phone A (driver) in airplane mode, sign an H2 batch with gate staff (codes copied by hand or by QR) | Outbox shows OFFLINE and 1 waiting; My Records shows ONLY ON THIS PHONE | |
| 2 | Close the app, reopen it still offline | the app opens from the phone (service worker); the pair is still there | |
| 3 | Turn the network back on | the outbox sends by itself; the child's sync status turns COMMITTED | |
| 4 | Send the same pair again (My Records → Send again) | the coordinator says it already had it; the child does not move twice | |

## 4. Demo handoff (from the released revision)

1. Reset the seeded trips (step 0).
2. **Both network receipts:** Reviewer → Trip audit → *Live transactions*: the
   Cardano seal read from the chain at the pinned seal address (cardanoscan
   link) and the Midnight contract and issue / spend transaction ids.
3. **Seal outcomes:** the rehearsal day sealed on preprod has one trip of each
   outcome: Complete, Discrepancy and Incomplete
   (`contracts/deploy/preprod-seal-run.json`).
4. **Family receipt inclusion:** Guardian → *Check my receipts*: ALL INCLUDED
   only against the root read from Cardano.
5. **SMS acknowledgement:** open the alert SMS link (`/ack?alertId=…&token=…`),
   tap Confirm; the alarm stops escalating.
6. **Offline recovery:** section 3, rows 1–3.

Anything not live on the day (an undelivered SMS channel, a missing receipt)
is labelled as such in the demo, as the plan's fallback says.

## Results

| Section | Passed | Failed | Notes / issue links |
|---|---|---|---|
| 1. Normal route | | | |
| 2. Disputed route | | | |
| 3. Offline recovery | | | |
| 4. Demo handoff | | | |

Exported walkthrough logs: _attach the `walkthrough-*.md` files from each phone here._