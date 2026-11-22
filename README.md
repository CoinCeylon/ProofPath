# ProofPath (Project Proposal)

**Verifiable custody for school transport.**

> Who has confirmed the handover? A tamper-proof chain of custody for every child, every school day, from the morning van to the adult who collects them.

ProofPath is a UniHack 2026 project by team **404 Braincells** from Edith Cowan University (ECU) Sri Lanka, built on a hybrid **Cardano + Midnight** design.

> [!NOTE]
> **Status: early draft.** The project is at the proposal stage. Read the full proposal: [docs/proofpath-proposal-draft-v1.0.pdf](docs/proofpath-proposal-draft-v1.0.pdf) (Draft v1.0, 22 November 2026). No code has been written yet. Everything runs on test networks only; no real funds are used.

## The problem

A Sri Lankan school child changes hands up to four times a day: guardian → van driver → school → driver → guardian. These handovers are verbal and visual, coordinated over phone calls and WhatsApp groups. GPS trackers show *where the van is*, not *who has the child*. That leaves three gaps:

1. **No shared record.** When a child is not where they should be, nobody can quickly and reliably establish who last confirmed receiving them.
2. **Conflicting incentives.** After an incident, the driver, the school and the family each hold a partial account, and each has a reason to tell it in their own favour.
3. **No natural owner.** Many vans serve two to four schools on one route, so a database run by any one party is a record the others must simply trust.

## The solution

A progressive web app in which every handover is confirmed by **the two adults who see the child change hands**, using a co-presence handshake between their phones.

- **Last confirmed holder.** Each child on today's roster has exactly one last confirmed holder at any time. Custody moves only through a handover signed by both the giver and the receiver.
- **Co-presence handshake.** The receiver's app shows a short-lived (about 30 s) QR code with a signed handover offer. The giver scans it, checks it and countersigns. Both phones have to be in the same place.
- **Batched gate confirmation.** At the school gate, staff do a visual headcount and sign the van's whole list once.
- **Silence is never success.** If a confirmation is missing past its time window, the server raises an alarm. If a child is still with the driver at the end of the route, the trip cannot close (end-of-route sweep).
- **Authorised collectors.** A guardian can name someone else to collect the child and issue a one-time collector credential that cannot be reused or used after the plan changes.
- **Tiered alerts.** In-app status, web push for routine events, SMS plus in-app alarms for critical events, and escalating calls if nobody acknowledges.

### The four handovers

| Handover | From → To | Holder becomes |
|---|---|---|
| H1 · Morning boarding | Guardian → Driver | Driver |
| H2 · Arrival at school | Driver → Gate staff | School |
| H3 · Afternoon boarding | Gate staff → Driver | Driver |
| H4 · Home stop | Driver → Guardian or collector | Guardian |

## Architecture

```
Web app (PWA) ──signed──▶ Coordinator (off-chain) ──seal──▶ Cardano (public)
                            │                                 ▲
                            │                                 │ attested handoff (2-of-3)
                            └───────────proofs──────────────▶ Midnight (private)
```

| Layer | Role |
|---|---|
| **Web app (PWA)** | One codebase for guardians, drivers, gate staff, collectors and reviewers. Handshake and device signing keys (WebCrypto), offline queue, on-duty alarms. No wallets or tokens for users. |
| **Coordinator (off-chain)** | Real-time custody authority, watchdog timers, alerts (push, SMS, calls), end-of-day relayer that pays fees, Midnight proof server. |
| **Cardano (public)** | Credential registry for drivers and staff devices. Aiken trip-seal validator. Each day's handovers are sealed as salted Merkle roots with an outcome of `Complete`, `Discrepancy` or `Incomplete`. |
| **Midnight (private)** | Private custody state, one-time collector credentials, and (stretch goal) a safety-record proof for operators. |

The blockchain is **not on the real-time path.** Gate releases can't wait for proof generation or block inclusion, so the coordinator decides in real time and the chains act as the tamper-proof audit and dispute layer, written at the end of each day. The coordinator is trusted for availability and ordering, but it can't forge a handover: every handover carries both witnesses' signatures, and each device keeps a copy of what it signed.

### Why a blockchain?

A conventional stack can provide signatures and encryption. What it can't provide cheaply is a **neutral witness**. The school, the operator and the family each have reasons to distrust whoever runs the log, and one van often serves several schools, so a public chain is the cheapest place to keep a record that none of them controls.

## Safety boundary

ProofPath **does** prove who confirmed each handover, when they were together and under which plan. It raises alarms when a confirmation is missing and keeps a record that no single party can alter after sealing.

ProofPath **does not** prove a child is physically safe, stop two colluding adults, or replace staff checks, safeguarding procedures or emergency services. Any pilot runs alongside existing procedures and never replaces them.

## Privacy

- No names, child identifiers or exact times go on Cardano. Only salted Merkle roots and seal outcomes are published.
- Salts are fresh per trip, and writes are batched at the end of the day, so the public chain can't be used to build a pattern-of-life record.
- Roster and contact details stay on the coordinator, encrypted at rest and accessed by role.
- The design follows Sri Lanka's Personal Data Protection Act No. 9 of 2022. The pilot uses consenting adult volunteers only.

## Hackathon scope

| | |
|---|---|
| **Build** | PWA with all roles; co-presence handshake; offline queue; coordinator with custody state, watchdog timers and tiered alerts; Aiken trip-seal validator and credential registry on Cardano testnet; Compact collector credential contract on Midnight Preprod; end-of-day relayer |
| **Stretch** | Safety-record proof; attested cross-chain handoff with three demo attesters |
| **Simulated** | Tier 3 automated calls; multi-school routes in demo data |
| **Out of scope** | Mainnet deployment, NFC badges, native apps, payments |

## Timeline

| Dates (2026) | Work |
|---|---|
| 22–24 Nov | Toolchains on both chains, hello-world contracts, design locked, pilot requests sent |
| 25 Nov – 1 Dec | PWA, handshake, coordinator, Aiken validator and registry |
| 26 Nov – 4 Dec | Compact collector credential (in parallel) |
| 2–8 Dec | ECU bus field test; school interview and dismissal observation |
| 5–10 Dec | Alert tiers and watchdog; attested handoff; safety-record proof (stretch) |
| 9–12 Dec | Metrics write-up, threat model, documentation, demo video |
| 14 Dec, 12:00 | Submission deadline |
| 17 Dec | Finale, University of Kelaniya |

## Team

| Member | Responsibilities |
|---|---|
| Janitha Illankoon | Lead developer: PWA, coordinator, Aiken validator, Compact contracts, relayer |
| Hansaka Jayasuriya (team leader) | Threat model, security testing, pilot coordination with ECU |
| Danula Osanda | School interview and observation, documentation, demo video, pitch |

## Contributing

> [!IMPORTANT]
> **Don't edit the proposal files directly.** `docs/proofpath-proposal.tex` and the PDF are maintained by Janitha only. A PDF can't be merged, so two people editing it at once means one person's work gets lost.

**To suggest a change to the proposal**, [open an issue](https://github.com/JanithaIllankoon/ProofPath/issues/new) instead:

1. Give it a short title, for example `proposal: clarify the end-of-route sweep`.
2. Say which section or page it's about.
3. Describe the change. Paste the new wording if you've written it.

Janitha will review it, update the LaTeX source, rebuild the PDF and close the issue.

**For anything else** (the README, code, other files), use a pull request:

1. Run `git pull` to get the latest version.
2. Create a branch: `git checkout -b short-description`.
3. Commit your changes and `git push -u origin short-description`.
4. Open a pull request on GitHub. Janitha will review and merge it.

## Documents

- [Project proposal, Draft v1.0](docs/proofpath-proposal-draft-v1.0.pdf): full design, threat model, edge cases, pilot plan, assumptions and open decisions
