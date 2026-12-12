# Measurements

Numbers we measured, and the ones we haven't yet. Everything runs on test networks, so fees are in test ADA (tADA), which has no value.

## Cardano Preprod

Fees, sizes and locked amounts are read from the chain (Koios, 13 December 2026).

| What | Transactions | Fee | Locked with the token | Size |
|---|---|---|---|---|
| Approve an operator, or give a phone its credential | 8 | 0.256–0.260 tADA each | 1.31–1.41 tADA each | about 2.1 KB |
| Revoke a credential | 1 | 0.277 tADA | None | 2.6 KB |
| Seal a rehearsal day: 3 trips, 4 gate batches | 1 | 1.226 tADA | 6.06 tADA | 10.5 KB |
| Seal a day run through the coordinator: 1 trip, 4 gate batches | 1 | 1.151 tADA | 2.92 tADA | 9.7 KB |

- **Outcomes:** the rehearsal day sealed one trip of each kind (`Complete`, `Discrepancy`, `Incomplete`). The coordinator's day sealed as `Complete`, with no gate batch left out.
- **Receipts:** 15 of 15 rehearsal receipts were checked against the roots read back from the chain.
- **Room left:** a three-batch day uses about 5.1M of the 14M memory units and 2.0G of the 10G CPU units a transaction may use. Each extra gate batch adds about 1.5M memory, so a van with more than about six batches a day needs a second transaction.

| Day | Transaction |
|---|---|
| Rehearsal, 2 December | [`56450ae4…d004ff`](https://preprod.cardanoscan.io/transaction/56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff) |
| Coordinator day, 7 December | [`836ae250…19cac88`](https://preprod.cardanoscan.io/transaction/836ae250bfb6050e1300ac6d2d55d49d8e30eee7a88ddc3a14f8aed3e19cac88) |

`npm run deploy:check` reads the registry and every recorded seal from the chain again. It needs no wallet.

## Midnight Preprod

| What | Result |
|---|---|
| Contract transactions confirmed by Midnight's indexer | 5 of 5: one deploy, two plans, two pickups |
| Making one pickup proof | 6 seconds on a developer laptop, after the collector sent their pass |
| From the plan being on chain to the pickup being on chain | 42 seconds in the 30 November run |
| Using the same pass twice | Refused |
| Wallet sync when the server starts | About an hour. Only collector passes wait for it |

The transaction ids are in [`preprod-receipts.json`](../contracts/compact/preprod-receipts.json).

## Tests

| Suite | Passing |
|---|---|
| TypeScript: protocol, coordinator, web app, relayer and Midnight contract | 327 |
| Aiken: registry and seal contracts | 96 |

The TypeScript tests include full days played through the real coordinator and sealed on a Cardano emulator that runs the real contract. The full count needs the Aiken and Compact compilers. On a fresh clone without them, 288 pass and 20 are skipped.

## Trials on real devices

Run by the team with made-up accounts, one phone and one laptop scanning each other's screens:

- **Normal route, 10 December:** all ten steps passed for four children, two homes and two schools. Receipts matched on both sides.
- **Disputed route, 10 December:** gate staff ticked two children and the driver ticked one. The second child stayed with the driver, a case opened, and the reviewer's signed resolution showed up for the guardian.
- **Offline, 10 December:** a handover signed with no network was sent by itself after reconnecting. Reopening the app offline on its first visit failed that day. That has been fixed, but we haven't repeated the test on a phone.

## Not measured yet

We set these targets in the proposal and have **no results** for them yet.

| Measure | Target |
|---|---|
| Time for one handover at a stop | 10 seconds or less |
| Time to confirm a whole van at the gate | 60 seconds or less |
| Signed handovers that never reach the server | 0 |
| False alarms per van per day | 1 or fewer |
| Time for a critical SMS to arrive | 60 seconds or less |
| What drivers, gate staff and parents think of it | Interviews |
