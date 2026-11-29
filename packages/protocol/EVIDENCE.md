# Evidence schema (protocol version 1)

Exactly what each witness signs. The code is in `src/evidence.ts`; this file is the reference for anyone re-implementing it, in particular the Aiken trip-seal validator.

## Conventions

| Item | Rule |
|---|---|
| Signature | Ed25519 over `domain ‖ 0x0A ‖ message`, where `domain` is ASCII such as `proofpath/stop-offer/v1` |
| Hash | BLAKE2b-256 (Cardano and Aiken native) |
| Digest of a signed message | `BLAKE2b-256(domain ‖ 0x0A ‖ message)`: the exact bytes that were signed |
| Integers | Big-endian: `u8`, `u16`, `u32`, `u64` |
| `text` | `u16` byte length, then UTF-8. Never empty |
| `list<T>` | `u16` count, then each item |
| Key | 32-byte Ed25519 public key |
| Hash, child ref, receipt | 32 bytes |
| Nonce | 16 random bytes |
| Time | `u64` Unix milliseconds |
| JSON form | Keys, hashes, nonces and signatures are lowercase hex; times are numbers |

Changing any layout means a new domain version (`/v2`) and a bump of `PROTOCOL_VERSION`. A golden test pins the stop-offer digest so an accidental change fails the build.

## Codes

| Role | Code | | Event | Code | Shape | Giver → receiver |
|---|---|---|---|---|---|---|
| guardian | 1 | | H1 | 1 | stop | guardian → driver |
| driver | 2 | | H2 | 2 | gate | driver → gate staff |
| gate_staff | 3 | | H3 | 3 | gate | gate staff → driver |
| collector | 4 | | H4 | 4 | stop | driver → guardian or collector |
| reviewer | 5 | | direct_dropoff | 16 | stop | guardian → gate staff |
| | | | gate_pickup | 17 | stop | gate staff → guardian or collector |
| | | | driver_transfer | 18 | stop | driver → a different driver |
| | | | self_release | 19 | release | driver alone |

Attestation: `two_device` = 1, `sms_otp` = 2 (SMS fallback evidence is verified from 28 Nov; until then it is rejected).

The parent rule (which earlier event's receipt may precede each event) is in `EVENT_RULES[kind].parents`. H1 and direct drop-off start a chain and carry no prior receipt; every other event needs one per child.

## Child references and salted order

```
childRef = BLAKE2b-256("proofpath/child-ref/v1\n" ‖ tripSalt[32] ‖ text(childId))
```

`tripSalt` is 32 fresh random bytes per trip, so the same child cannot be linked across days. **Salted roster order** means child refs sorted by their bytes. Every list of children is encoded in that order, whatever order the caller gave.

## Stop handovers (H1, H4, direct drop-off, gate pickup, driver transfer)

The receiver shows a signed offer as a QR code. The giver scans it, checks it and signs a return, which the receiver scans back. Each phone keeps both.

**Stop offer**, signed by the receiver, domain `proofpath/stop-offer/v1`:

| Field | Encoding |
|---|---|
| event code | `u8` |
| attestation code | `u8` |
| tripId | `text` |
| stopId (for example `home:family-7`) | `text` |
| planVersion | `u32` |
| giver role code | `u8` |
| receiver role code | `u8` |
| receiver key | 32 bytes |
| children | `list` of: childRef (32), `u8` hasPrior, then priorReceipt (32) only if hasPrior = 1 |
| nonce | 16 bytes |
| issuedAt | `u64` |
| expiresAt | `u64`, at most 30 000 ms after issuedAt |

**Stop return**, signed by the giver, domain `proofpath/stop-return/v1`:

| Field | Encoding |
|---|---|
| offer digest | 32 bytes |
| giver key | 32 bytes |
| capturedAt | `u64`, between issuedAt and expiresAt |

**Stop receipt** = `BLAKE2b-256("proofpath/stop-receipt/v1\n" ‖ offerDigest ‖ returnDigest)`. It becomes each child's prior receipt at their next event.

## Gate batches (H2, H3)

Both sides sign their own observed set for one trip, school, phase and batch, over the same roster and salt.

**Observed root**: a Merkle root over every roster child for this batch in salted order, with leaf `childRef (32) ‖ u8 (1 if observed, else 0)`. The two sides' roots are equal exactly when they observed the same children.

**Parent map root**: a Merkle root over the children the giver hands over, in salted order, with leaf `childRef (32) ‖ parentReceipt (32)`.

**Gate offer**, signed by the receiver, domain `proofpath/gate-offer/v1`:

| Field | Encoding |
|---|---|
| phase event code (2 or 3) | `u8` |
| tripId | `text` |
| schoolId | `text` |
| batchId | `text` |
| planVersion | `u32` |
| giver role code | `u8` |
| receiver role code | `u8` |
| receiver key | 32 bytes |
| rosterSize | `u16` |
| observedCount | `u16` |
| observedRoot | 32 bytes |
| nonce | 16 bytes |
| issuedAt | `u64` |
| expiresAt | `u64` |

**Gate return**, signed by the giver, domain `proofpath/gate-return/v1`:

| Field | Encoding |
|---|---|
| offer digest | 32 bytes |
| giver key | 32 bytes |
| capturedAt | `u64` |
| rosterSize | `u16` |
| observedCount | `u16` (the giver's own set) |
| observedRoot | 32 bytes (the giver's own set) |
| parentCount | `u16` |
| parentMapRoot | 32 bytes |

**Gate receipt** = `BLAKE2b-256("proofpath/gate-receipt/v1\n" ‖ offerDigest ‖ returnDigest)`.
**Gate rider receipt** = `BLAKE2b-256("proofpath/gate-rider-receipt/v1\n" ‖ gateReceipt ‖ childRef)`, issued only for children both sides observed. It is that child's prior receipt at the next event. Children seen by one side only keep their holder and get a mismatch case.

## Self-release

**Release statement**, signed by the driver alone, domain `proofpath/release/v1`: event code 19 (`u8`), tripId (`text`), stopId (`text`), planVersion (`u32`), driver key (32), children (same list as a stop offer, each with a prior receipt), capturedAt (`u64`). The coordinator must also find a guardian-signed self-release permission for every child in that plan version.

**Release receipt** = `BLAKE2b-256("proofpath/release-receipt/v1\n" ‖ releaseDigest)`.

## QR codes

The phones pass offers and returns to each other as QR codes (`src/handover-qr.ts`). A code carries one signed message, unchanged:

```
"PP1:" ‖ base45( kind ‖ message ‖ signature )
```

| Part | Encoding |
|---|---|
| prefix | ASCII `PP1:` (protocol 1). Anything else is not a ProofPath code |
| kind | `u8`: stop offer = 1, stop return = 2, gate offer = 3, gate return = 4 |
| message | the exact bytes from the tables above, without the domain tag |
| signature | 64 bytes, by the receiver key (offers) or the giver key (returns) inside the message |

Base45 (RFC 9285) uses only QR alphanumeric characters, so codes stay compact: about 350 characters for a two-child H1 offer, 210 for a stop return and 320 for a gate offer or return.

On scan, `decodeHandoverQr` rejects anything that is not the one canonical encoding (for example children out of salted order, or trailing bytes) and checks the signature against the key inside the message. Then:

- **Giver, scanning an offer:** `checkOfferWindow` refuses an expired offer, or one issued more than 5 seconds in the future by the receiver's clock. The giver's capture time is moved up to the issue time when the giver's clock is slightly behind (`captureTime`), so a valid pair never fails on clock skew. Expiry is never extended.
- **Receiver, scanning a return:** `checkStopPair` applies `verifyStopEvidence`. `checkGatePair` checks roles, distinct keys, window, roster size, the offer digest and both signatures, and reports whether both sides signed the same observed set. Which riders differ, and the giver's parent map, are checked by the coordinator with `verifyGateEvidence` once both phones sync their lists. Those lists are too large for a code.

## Registry actions

Issuers change the credential registry with signed actions (`src/registry-actions.ts`). Each is signed by the issuer's own key, domain `proofpath/registry-action/v1`, and applied through the registry rules in `src/registry.ts`.

| Field | Encoding |
|---|---|
| action code | `u8`: mint = 1, burn = 2, approve = 3, remove approval = 4 |
| issuerId | `text` (operator or school id) |
| nonce | 16 bytes |
| at | `u64`, when the issuer signed |
| mint | role code `u8` (driver 2, gate staff 3), device key (32), then `0`, or `1` and `expiresAt` (`u64`) for a day credential |
| burn | device key (32) |
| approve, remove approval | operatorId (`text`) |

The action id is `BLAKE2b-256(domain ‖ 0x0A ‖ action)`. An adapter refuses an action whose signature isn't from the issuer's registered key, an action it has applied before (so an old approval can't be replayed after removal), and one whose `at` is more than 10 minutes from its clock.

## Merkle trees

RFC 9162 with BLAKE2b-256: `leaf = H(0x00 ‖ data)`, `node = H(0x01 ‖ left ‖ right)`, split at the largest power of two below n, and the empty tree is `H()` (no input). `inclusionProof` and `verifyInclusion` give the audit paths used for family inclusion in the daily seal.

## Seal outcome

Missing required proof → `Incomplete`; otherwise any mismatch → `Discrepancy`; otherwise `Complete`. When both faults occur the outcome is `Incomplete` and both faults are kept in the audit record (`sealOutcome`).

A trip counts as missing a required gate stage when no batch for that stage was signed by both sides. A one-sided batch, where only the offer was signed, counts as missing. Any batch signed by both sides with different observed roots counts as a mismatch, even if a later batch for the same stage matches. Missing stop stages and open cases are added from the coordinator (`tripSealFindings`). The Aiken trip-seal validator applies the same rule (`contracts/aiken/lib/proofpath/seal.ak`).

The seal names a trip by `tripRef = BLAKE2b-256("proofpath/trip-ref/v1" ‖ 0x0A ‖ tripSalt[32] ‖ text(tripId))`, so seals from different days can't be linked.

## What the coordinator still checks

`verifyStopEvidence`, `verifyGateEvidence` and `verifyReleaseEvidence` check one piece of evidence on its own. The coordinator must also check, against its own state:

- each key is currently registered for its role (and for the school, for gate staff): `checkStopKeys` and `checkGateKeys` in `src/handover-keys.ts` do this against a registry snapshot, judging credentials at the capture time;
- the offer is still live when submitted online (`isOfferLive`);
- each prior or parent receipt is that child's **current** receipt, from an event listed in the parent rule;
- the plan version is the child's current one, and any plan-change event is authorised in it;
- a nonce is never accepted twice.
