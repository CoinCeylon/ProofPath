# Threat model

What could go wrong with ProofPath, what the prototype does about it, and what is still open. It describes the code in this repository, not the full design in the [proposal](proofpath-proposal-draft-v1.0.pdf).

## What we protect

| Asset | Why it matters |
|---|---|
| Who last received each child | It's the one question everyone asks when a child is missing |
| The history of handovers | It must hold up when the driver, the school and the family disagree |
| Children's and families' details | Names, guardians, home stops and daily patterns must never be public |
| Device signing keys | A stolen key could confirm a handover that didn't happen |

## Who we trust, and for what

| Party | Trusted for | Not trusted for |
|---|---|---|
| Two adults at a handover | Not colluding with each other | Telling the truth on their own. One signature is never enough for a normal handover |
| Coordinator (our server) | Being online, ordering events, keeping private data private | Forging a two-phone handover: it doesn't hold the phones' keys, and each phone keeps its own copy of what it signed |
| Van operators and schools | Giving credentials only to their own drivers and gate staff | Vouching for each other's staff: a driver counts only if a school on the trip approved their operator |
| Cardano and Midnight | Keeping what was written, and running the contracts as written | Knowing what happened in the real world |

## Threats

| Threat | What the prototype does | What's left |
|---|---|---|
| Someone confirms from far away | The receiver shows a signed QR code that expires after 30 seconds. The giver scans it and signs back, and the receiver scans that | Two colluding adults could relay the code over a live video call |
| A driver claims a child who isn't there | The guardian must sign the morning pickup. At the gate, both sides tick the children separately and their lists are compared | The guardian and the driver agreeing to lie |
| A screenshot or second use of a collector's pass | Each pass gives one one-time tag, recorded on Midnight. A second use repeats the tag and is refused | None known for reuse |
| An old pass after the plan changed | A pass works only for the current plan version. A new version makes older passes stale | A short delay until the new plan is confirmed |
| The wrong person turns up with a pass | The pass is tied to the collector's own phone key. The guardian compares a match code on both phones before approving | The guardian approving without checking |
| A phone is stolen | The signing key is encrypted with the PIN (PBKDF2 with 600,000 rounds, AES-256-GCM). After repeated wrong PINs the app locks for 30 seconds, doubling up to an hour. The issuer can revoke the key | Someone who copies the browser's storage can guess the PIN offline, so a short PIN only buys time to revoke |
| A dismissed driver keeps the app | The operator or school revokes the credential. On Cardano that burns its token, and the seal contract refuses handovers signed with it | Revocations on the coordinator aren't copied to Cardano automatically yet |
| A child is left on the van | The route can't be closed while any child is still with the driver. Trying raises an alarm and a case | The driver never tries to close the route, unless a deadline is set to catch it |
| A handover never happens | The server watches the deadlines set for a trip and raises the alarm itself, so it doesn't depend on a phone. Unanswered alarms escalate | Deadlines that are missing or set wrongly |
| Handovers made offline are backdated | Both phones' signed times are checked against each other, the previous handover and the sync time. Suspicious ones are flagged for review | A phone's clock is a claim, not proof |
| A reviewer rewrites history | A resolution is a new signed record. It never replaces the original, and the guardian sees it | A bad decision is visible, not prevented |
| The coordinator hides a mismatch at the school gate | The Cardano contract checks the phones' signatures itself and works out the outcome from the evidence. The coordinator can't choose `Complete` | It supplies the count of missing stops and open cases, and the receipts root, and the contract can't check those |
| The coordinator changes records later | Each day is sealed at an address with no way to spend from it. A guardian's phone reads the seal from Cardano and checks that their own handovers are in it | Changes made before the day is sealed, if neither phone's copy is compared |
| Public data reveals a child's routine | No names, children, guardians or home stops go on chain, and the salt changes every trip | School gate times are public, see below |

## Known gaps in the prototype

We'd fix these before any real child's data goes near the system.

1. **No real login.** The API accepts the account id the app sends. Handovers, pass approvals and case resolutions need a signature from a linked phone, but anyone who can reach the server can read the demo data, and can link their own phone to a guardian or reviewer account. Only drivers and gate staff need an issuer's approval first.
2. **Demo issuer keys are public.** The van company's and schools' test keys are in `fixtures/keys.json` so anyone can try the app. Real issuers need their own keys, kept off the phones they approve.
3. **Gate times are public.** To let the contract check signatures, the seal transaction carries each gate batch's signed bytes: trip, school and batch ids, both phones' public keys, the headcounts and the exact times. It never includes names, children or home stops. The fix is for phones to sign a second, time-free record, see [contracts/aiken/README.md](../contracts/aiken/README.md).
4. **The server sees the pass secret briefly.** It makes the Midnight proof on the collector's behalf, then wipes the secret. Proving on the phone would remove this.
5. **Sealing twice isn't blocked on chain.** The relayer checks for an existing seal first, but the contract doesn't.
6. **No rate limiting** on the API.
7. **No outside security review.** The automated tests cover the cases above that the code handles, but nobody independent has tested it.

## What ProofPath can't do

It proves **who confirmed** a handover. It doesn't prove a child is physically safe, stop two adults who agree to lie, or replace staff checks, safeguarding procedures or emergency services.
