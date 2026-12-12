# Who it's for and how it could last

> [!NOTE]
> The payers and the adoption plan are our best guesses and still need testing with real schools and operators. The costs come from published prices and our own test transactions.

## Who uses it

| Who | What they get |
|---|---|
| **Parents** | They know who has their child, and can let someone else collect them once, safely |
| **Van drivers and operators** | Protection from unfair blame, and a record that helps them win customers |
| **School gate staff** | One quick confirmation for a whole van instead of calls and paper lists |
| **School safeguarding leads** | A clear history when something goes wrong, instead of three different stories |

## Who pays

| Payer | Why they'd pay | What could stop them |
|---|---|---|
| **Van operators** (first choice) | A verified safety record is something parents can choose them for | Operators who prefer less accountability won't join by themselves |
| **Schools** | It's part of their duty of care and cuts disputes at dismissal | Slow budgets and approvals |
| **Parents** (optional extra) | SMS alerts and one-time pickup passes | We don't know if they'd pay |

We'd test a monthly fee per van first, because that's one bill to one business instead of many small ones to families.

## How it spreads

1. **One school and the operators who serve it.** The school approves each operator, and parents see which vans are verified.
2. **Along the routes.** Many vans serve two to four schools. Once a van uses ProofPath, the other schools on its route can join without adding a new van.
3. **Parents asking for it.** When parents can compare operators by a record nobody can edit, operators have a reason to join.

## What it costs to run

| Cost | Per van |
|---|---|
| **SMS** | LKR 0.64–0.84 per message on [Text.lk](https://text.lk/pricing/). If every one of a child's 88 handovers a month (4 a day, 22 days) sent one, that's about LKR 56–74 per child. Normal use is far lower, because only critical alerts need SMS |
| **Cardano fees** | About 1.15 ADA a day with four gate batches, so about 230 ADA for a 200-day school year |
| **Cardano deposits** | About 2.9 ADA locked with each day's seal, so about 580 ADA a year. It's locked for good |
| **Midnight** | A fee for each plan and each collector pickup, only on days someone else collects. Not measured yet |
| **Server** | One small server for many vans |

**The deposits are the cost to fix before a real launch.** Today every trip gets its own permanent seal on Cardano. Putting several trips or vans under one seal would share that cost between them. It means changing the seal contract, so it's the next design step.

## Why it needs a blockchain

A normal database could store the same signatures. What it can't offer is an owner everyone trusts. The school, the operator and the family each have a reason to doubt a record the others control, and one van often serves several schools, so nobody is the natural owner. A public chain is a neutral place to keep the daily record.

- **Cardano** holds what must be public: which phones are approved, and each day's outcome, with no names.
- **Midnight** holds what must stay private: a collector proves they're allowed to collect a child without revealing who they are.

## What we need to find out next

1. Will operators pay, and how much? Will schools ask for it?
2. Who should run the server: a school, an operators' group, or a neutral company? Whoever runs it is responsible for children's data under Sri Lanka's Personal Data Protection Act.
3. Is it fast enough at a busy school gate?

The plan for answering these is a trial of the handover on university buses with adult volunteers, plus a school interview and watching one dismissal. It's described in the [proposal](proofpath-proposal-draft-v1.0.pdf). This repository has no results from it yet.
