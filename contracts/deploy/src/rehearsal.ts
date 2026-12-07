import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  childRef,
  fromHex,
  gateOfferDigest,
  gateReceipt,
  gateReturnDigest,
  hash,
  observedSet,
  parentMap,
  planEditsRoot,
  signDayManifest,
  signGateOffer,
  signGateReturn,
  toHex,
  tripRef,
  utf8,
  type GateOffer,
  type GateReturn,
  type GateStage,
  type Hex,
  type ManifestTrip,
  type SignedDayManifest,
  type StopStage,
  type TripDayEvidence,
} from '@proofpath/protocol';
import type { PreprodPlan } from './plan.js';

// A rehearsal day for van-1, signed fresh by the fixture devices so it can be
// sealed now (a seal can only be made within a day of its cutoff). Three trips,
// one per outcome:
//
// - Complete:    H2 and H3 at school A, both sides see both children;
// - Discrepancy: H2 at school A, gate staff miss a child, so the roots differ;
// - Incomplete:  H2 at school B matched, but one child's H4 never happened.
//
// TEST DATA ONLY: the device and coordinator keys are the public fixture keys.

const ROOT = resolve(import.meta.dirname, '../../..');

/** A rehearsal day starts this long before its cutoff. */
export const REHEARSAL_DAY_MS = 12 * 3_600_000;

/** The label a Preprod rehearsal uses: its cutoff to the minute, e.g. 20261202T0739. */
export const rehearsalLabel = (cutoff: number) => new Date(cutoff).toISOString().slice(0, 16).replace(/[-:]/g, '');

interface KeyFile {
  actors: { actorId: string; publicKeyHex: string; secretKeyHex: string }[];
  coordinator: { publicKeyHex: string; secretKeyHex: string };
}

const keys = (): KeyFile => JSON.parse(readFileSync(resolve(ROOT, 'fixtures/keys.json'), 'utf8')) as KeyFile;

/** Deterministic test bytes from a label, like fixtures/src/build.ts. */
const derived = (label: string, bytes: number) => toHex(hash(utf8(`proofpath/rehearsal/v1\n${label}`)).slice(0, bytes));

export interface RehearsalDay {
  signed: SignedDayManifest;
  evidence: TripDayEvidence[];
  /** The outcome each trip should seal with, in manifest order. */
  outcomes: ('Complete' | 'Discrepancy' | 'Incomplete')[];
}

/**
 * Signs a rehearsal day. Handovers happen in the hour before `cutoff`, and the
 * manifest is signed at `cutoff`, so the day can be sealed from then on.
 * `label` keeps trip ids (and so seal token names) unique per rehearsal.
 */
export function rehearsalDay(plan: PreprodPlan, o: { cutoff: number; label: string }): RehearsalDay {
  const k = keys();
  const actor = (id: string) => {
    const a = k.actors.find((x) => x.actorId === id);
    if (!a) throw new Error(`no fixture key for ${id}`);
    return { key: a.publicKeyHex, secret: fromHex(a.secretKeyHex) };
  };
  const driver = actor('driver-1');
  const gateA = actor('gate-a');
  const gateB = actor('gate-b');
  const policyOf = (id: string) => plan.issuers.find((i) => i.id === id)?.policyId ?? '';
  const dayStart = o.cutoff - REHEARSAL_DAY_MS;
  let clock = o.cutoff - 3_600_000;

  function batch(
    tripId: string,
    salt: Hex,
    stage: GateStage,
    staff: { key: Hex; secret: Uint8Array },
    roster: Hex[],
    seen: { receiver: Hex[]; giver: Hex[] },
    parents: Record<Hex, Hex>,
  ) {
    const [giver, receiver] = stage.phase === 'H2' ? [driver, staff] : [staff, driver];
    const issuedAt = (clock += 60_000);
    const offer: GateOffer = {
      scope: { tripId, schoolId: stage.schoolId, phase: stage.phase, batchId: `${tripId}-${stage.schoolId}-${stage.phase}`, planVersion: 1 },
      giverRole: stage.phase === 'H2' ? 'driver' : 'gate_staff',
      receiverRole: stage.phase === 'H2' ? 'gate_staff' : 'driver',
      receiverKey: receiver.key,
      ...observedSet(roster, seen.receiver),
      nonce: derived(`nonce:${tripId}:${stage.schoolId}:${stage.phase}:${salt}`, 16),
      issuedAt,
      expiresAt: issuedAt + 30_000,
    };
    const ret: GateReturn = {
      offerDigest: gateOfferDigest(offer),
      giverKey: giver.key,
      capturedAt: issuedAt + 8_000,
      ...observedSet(roster, seen.giver),
      ...parentMap(seen.giver.map((c) => ({ childRef: c, parentReceipt: parents[c] as Hex }))),
    };
    const input = {
      offer,
      receiverSignature: signGateOffer(offer, receiver.secret),
      giver: { ret, signature: signGateReturn(ret, giver.secret) },
    };
    return { input, receipt: gateReceipt(gateOfferDigest(offer), gateReturnDigest(ret)) };
  }

  function trip(n: number, school: 'school-a' | 'school-b', plan: { gates: GateStage[]; unticked?: boolean; missingH4?: boolean }) {
    const tripId = `rehearsal-${o.label}-${n}`;
    const salt = derived(`salt:${tripId}`, 32);
    const children = [`child-${n}a`, `child-${n}b`].map((c) => childRef(salt, c));
    const h1 = Object.fromEntries(children.map((c) => [c, derived(`h1:${tripId}:${c}`, 32)])) as Record<Hex, Hex>;
    const staff = school === 'school-a' ? gateA : gateB;
    const receipts: Hex[] = Object.values(h1);
    const batches = plan.gates.map((stage, i) => {
      const receiverSeen = plan.unticked && i === 0 ? children.slice(0, 1) : children;
      const b = batch(tripId, salt, stage, staff, children, { receiver: receiverSeen, giver: children }, h1);
      receipts.push(b.receipt);
      return b.input;
    });
    const stops: StopStage[] = children.flatMap((c) => [
      { childRef: c, kind: 'H1' as const },
      { childRef: c, kind: 'H4' as const },
    ]);
    // Each child's H4 is a committed receipt too, except the one that never happened.
    const committedStops = stops.filter((s, i) => !(plan.missingH4 && i === stops.length - 1));
    for (const s of committedStops.filter((x) => x.kind === 'H4')) receipts.push(derived(`h4:${tripId}:${s.childRef}`, 32));
    const manifestTrip: ManifestTrip = {
      tripId,
      tripRef: tripRef(salt, tripId),
      planVersion: 1,
      planEditsRoot: planEditsRoot([]),
      schools: [{ schoolId: school, policyId: policyOf(school) }],
      gates: plan.gates,
      stops,
    };
    return { trip: manifestTrip, batches, committedStops, openCases: 0, receipts } satisfies TripDayEvidence;
  }

  const evidence = [
    trip(1, 'school-a', {
      gates: [
        { schoolId: 'school-a', phase: 'H2' },
        { schoolId: 'school-a', phase: 'H3' },
      ],
    }),
    trip(2, 'school-a', { gates: [{ schoolId: 'school-a', phase: 'H2' }], unticked: true }),
    trip(3, 'school-b', { gates: [{ schoolId: 'school-b', phase: 'H2' }], missingH4: true }),
  ];
  const signed = signDayManifest(
    {
      vanId: 'van-1',
      dayStart,
      cutoff: o.cutoff,
      issuedAt: o.cutoff,
      coordinatorKey: k.coordinator.publicKeyHex,
      trips: evidence.map((e) => e.trip),
    },
    fromHex(k.coordinator.secretKeyHex),
  );
  return { signed, evidence, outcomes: ['Complete', 'Discrepancy', 'Incomplete'] };
}

/** The coordinator's Cardano signing key, from the fixture keys. TEST DATA ONLY. */
export function coordinatorSecretHex(): Hex {
  return keys().coordinator.secretKeyHex;
}
