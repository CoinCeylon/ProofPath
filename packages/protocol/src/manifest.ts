import { compareBytes, fromHex, HASH_LEN, hash, KEY_LEN, SIG_LEN, toHex, utf8 } from './bytes.js';
import { ByteWriter } from './encoding.js';
import { EVENT_RULES, type EventKind } from './events.js';
import type { Hex } from './evidence.js';
import { merkleRoot } from './merkle.js';
import { sign, verify } from './signing.js';
import type { GateStage } from './seal.js';

// The day manifest: what the coordinator signs once the trip day is over, so
// the relayer knows which stages each trip had to prove. One manifest covers
// one van for one day. The trip-seal validator trusts the coordinator for the
// expected stages, so they come only from here, bound to the verified plan
// edits and the final plan version of each trip.

export const MANIFEST_DOMAIN = 'proofpath/day-manifest/v1';
const PLAN_EDITS_DOMAIN = 'proofpath/plan-edits/v1';

/** Cardano policy ids are 28 bytes. */
export const POLICY_ID_LEN = 28;

/** A stop stage the final plan requires for one child: H1, H4 or a plan exception. */
export interface StopStage {
  childRef: Hex;
  kind: Exclude<EventKind, 'H2' | 'H3'>;
}

/** Which school credential policy a school id in a signed gate scope stands for. */
export interface ManifestSchool {
  schoolId: string;
  policyId: Hex;
}

export interface ManifestTrip {
  tripId: string;
  /** tripRef(trip salt, trip id): the seal token's name. */
  tripRef: Hex;
  /** The plan version in force at the cutoff. */
  planVersion: number;
  /** planEditsRoot over every verified edit of this trip's plan, oldest first. */
  planEditsRoot: Hex;
  schools: ManifestSchool[];
  gates: GateStage[];
  stops: StopStage[];
}

export interface DayManifest {
  vanId: string;
  /** Start of the trip day (Unix ms). */
  dayStart: number;
  /** No handover counts after this. */
  cutoff: number;
  /** When the coordinator signed the manifest; never before the cutoff. */
  issuedAt: number;
  /** The coordinator's Ed25519 key; its BLAKE2b-224 hash is the trip-seal validator's `coordinator`. */
  coordinatorKey: Hex;
  trips: ManifestTrip[];
}

export interface SignedDayManifest {
  manifest: DayManifest;
  signature: Hex;
}

/**
 * Binds the manifest to the plan edits it was built from: a Merkle root over
 * each verified edit's signed digest, oldest first. No edits gives the empty root.
 */
export function planEditsRoot(editDigests: readonly Hex[]): Hex {
  return toHex(merkleRoot(editDigests.map((d) => hash(utf8(`${PLAN_EDITS_DOMAIN}\n`), fromHex(d, HASH_LEN)))));
}

const gateCode = (s: GateStage) => EVENT_RULES[s.phase].code;

export function encodeDayManifest(m: DayManifest): Uint8Array {
  return new ByteWriter()
    .text(m.vanId, 'vanId')
    .u64(m.dayStart)
    .u64(m.cutoff)
    .u64(m.issuedAt)
    .fixed(fromHex(m.coordinatorKey), KEY_LEN, 'coordinatorKey')
    .list(
      m.trips,
      (w, t) =>
        w
          .text(t.tripId, 'tripId')
          .fixed(fromHex(t.tripRef), HASH_LEN, 'tripRef')
          .u32(t.planVersion)
          .fixed(fromHex(t.planEditsRoot), HASH_LEN, 'planEditsRoot')
          .list(t.schools, (ws, s) => ws.text(s.schoolId, 'schoolId').fixed(fromHex(s.policyId), POLICY_ID_LEN, 'policyId'), 'schools')
          .list(t.gates, (wg, g) => wg.text(g.schoolId, 'schoolId').u8(gateCode(g)), 'gates')
          .list(t.stops, (wst, s) => wst.fixed(fromHex(s.childRef), HASH_LEN, 'childRef').u8(EVENT_RULES[s.kind].code), 'stops'),
      'trips',
    )
    .finish();
}

/** Digest of the signed manifest bytes, for receipts and the audit page. */
export function dayManifestDigest(m: DayManifest): Hex {
  return toHex(hash(utf8(`${MANIFEST_DOMAIN}\n`), encodeDayManifest(m)));
}

export function signDayManifest(m: DayManifest, coordinatorSecretKey: Uint8Array): SignedDayManifest {
  return { manifest: m, signature: toHex(sign(MANIFEST_DOMAIN, encodeDayManifest(m), coordinatorSecretKey)) };
}

export function dayManifestSigned(s: SignedDayManifest): boolean {
  try {
    return verify(MANIFEST_DOMAIN, encodeDayManifest(s.manifest), fromHex(s.signature, SIG_LEN), fromHex(s.manifest.coordinatorKey, KEY_LEN));
  } catch {
    return false;
  }
}

/** Stops in salted order, so the same plan always gives the same manifest bytes. */
export function sortStops(stops: readonly StopStage[]): StopStage[] {
  return [...stops].sort((a, b) => compareBytes(fromHex(a.childRef), fromHex(b.childRef)) || EVENT_RULES[a.kind].code - EVENT_RULES[b.kind].code);
}

// ---------------------------------------------------------------- checking after the cutoff

/** A trip day is at most 24 hours, the same limit as the trip-seal validator. */
export const MANIFEST_DAY_MAX_MS = 24 * 60 * 60 * 1000;

export type ManifestError =
  | 'malformed'
  | 'wrong_coordinator'
  | 'signature_invalid'
  | 'day_too_long'
  | 'signed_before_cutoff'
  | 'before_cutoff'
  | 'no_trips'
  | 'duplicate_trip'
  | 'duplicate_school'
  | 'duplicate_stage'
  | 'stage_for_unknown_school';

/**
 * What the relayer checks before it seals a van's day: the manifest is the
 * expected coordinator's, correctly signed, signed after the cutoff (so no
 * plan edit made later in the day is missing), the cutoff has passed, and each
 * trip's stages are unique and name only the trip's own schools.
 */
export function checkDayManifest(s: SignedDayManifest, o: { coordinatorKey: Hex; now: number }): ManifestError[] {
  const m = s.manifest;
  try {
    encodeDayManifest(m);
  } catch {
    return ['malformed'];
  }
  const errors: ManifestError[] = [];
  if (m.coordinatorKey !== o.coordinatorKey) errors.push('wrong_coordinator');
  if (!dayManifestSigned(s)) errors.push('signature_invalid');
  if (!(m.cutoff > m.dayStart) || m.cutoff - m.dayStart > MANIFEST_DAY_MAX_MS) errors.push('day_too_long');
  if (m.issuedAt < m.cutoff) errors.push('signed_before_cutoff');
  if (o.now < m.cutoff) errors.push('before_cutoff');
  if (m.trips.length === 0) errors.push('no_trips');

  const unique = (keys: string[]) => new Set(keys).size === keys.length;
  if (!unique(m.trips.map((t) => t.tripRef)) || !unique(m.trips.map((t) => t.tripId))) errors.push('duplicate_trip');
  for (const t of m.trips) {
    const schools = t.schools.map((x) => x.schoolId);
    if (!unique(schools)) errors.push('duplicate_school');
    if (!unique(t.gates.map((g) => `${g.schoolId}/${g.phase}`)) || !unique(t.stops.map((x) => `${x.childRef}/${x.kind}`))) {
      errors.push('duplicate_stage');
    }
    if (t.gates.some((g) => !schools.includes(g.schoolId))) errors.push('stage_for_unknown_school');
  }
  return [...new Set(errors)];
}
