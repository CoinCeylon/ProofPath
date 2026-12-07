import { readFileSync } from 'node:fs';
import {
  checkDayManifest,
  type BatchRefusal,
  type Hex,
  type ManifestError,
  type SignedDayManifest,
  type TripDayEvidence,
  type TripSealBuild,
  type TripSealDatum,
} from '@proofpath/protocol';

// A real van day from the coordinator, for the relayer to seal instead of the
// rehearsal day. The coordinator exports it after the cutoff
// (POST /api/vans/:vanId/manifest) as its signed day manifest plus each trip's
// evidence, and serves the latest export at GET /api/vans/:vanId/manifest.
//
// The relayer trusts none of it until it checks out here: the manifest must be
// for the van asked for, signed by the coordinator key the seal script is
// applied to, signed after a cutoff that has passed, and the evidence must
// follow the manifest's trips one for one. Each trip's required stages are
// later taken from the signed manifest, never from the evidence.

export interface CoordinatorDay {
  signed: SignedDayManifest;
  evidence: TripDayEvidence[];
}

export type CoordinatorDayError =
  | ManifestError
  | 'wrong_van'
  | 'evidence_count'
  | 'evidence_out_of_order';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Reads `{ signed, evidence }` from the export's JSON, or throws if it is not that shape. */
export function parseDayExport(body: unknown): CoordinatorDay {
  if (!isObject(body)) throw new Error('the day export is not a JSON object');
  const { signed, evidence } = body;
  if (!isObject(signed) || !isObject(signed.manifest) || typeof signed.signature !== 'string') {
    throw new Error('the day export has no signed manifest');
  }
  const m = signed.manifest;
  if (typeof m.vanId !== 'string' || typeof m.coordinatorKey !== 'string' || !Array.isArray(m.trips)) {
    throw new Error('the signed manifest is missing its van, coordinator key or trips');
  }
  if (!Array.isArray(evidence) || evidence.some((e) => !isObject(e) || !isObject(e.trip) || !Array.isArray(e.batches))) {
    throw new Error('the day export has no evidence for its trips');
  }
  return { signed: signed as unknown as SignedDayManifest, evidence: evidence as TripDayEvidence[] };
}

/**
 * Everything wrong with a coordinator day before it may be sealed: the
 * manifest check (checkDayManifest) plus the van and the evidence order.
 * An empty list means it may go on to the seal builder.
 */
export function checkCoordinatorDay(
  day: CoordinatorDay,
  o: { vanId: string; coordinatorKey: Hex; now: number },
): CoordinatorDayError[] {
  const errors: CoordinatorDayError[] = [...checkDayManifest(day.signed, { coordinatorKey: o.coordinatorKey, now: o.now })];
  const trips = day.signed.manifest.trips;
  if (day.signed.manifest.vanId !== o.vanId) errors.push('wrong_van');
  if (day.evidence.length !== trips.length) errors.push('evidence_count');
  else if (day.evidence.some((e, i) => e.trip.tripRef !== trips[i]?.tripRef || e.trip.tripId !== trips[i]?.tripId)) {
    errors.push('evidence_out_of_order');
  }
  return errors;
}

/** Plain words for each error, for the relayer's log. */
export const DAY_ERROR_TEXT: Readonly<Record<CoordinatorDayError, string>> = {
  malformed: 'the manifest cannot be encoded',
  wrong_coordinator: 'it is signed by a different coordinator key from the one the seal script expects',
  signature_invalid: "the coordinator's signature does not check",
  day_too_long: 'the day is empty or longer than 24 hours',
  signed_before_cutoff: 'it was signed before its cutoff',
  before_cutoff: 'its cutoff has not passed yet',
  no_trips: 'it has no trips',
  duplicate_trip: 'a trip appears twice',
  duplicate_school: 'a school appears twice in one trip',
  duplicate_stage: 'a stage appears twice in one trip',
  stage_for_unknown_school: "a gate stage names a school that is not on the trip",
  wrong_van: 'it is for a different van',
  evidence_count: 'the evidence does not have one entry per manifest trip',
  evidence_out_of_order: 'the evidence does not follow the manifest trips in order',
};

/** Plain words for why the validator would refuse a gate batch. */
export const REFUSAL_TEXT: Readonly<Record<BatchRefusal, string>> = {
  malformed: 'the signed bytes cannot be encoded',
  wrong_roles: 'the giver and receiver roles are wrong for this phase',
  unknown_school: 'the school is not on the trip',
  other_trip: 'the batch is signed for another trip',
  stage_not_required: 'this gate stage is not in the signed plan',
  receiver_signature_invalid: "the receiving phone's signature does not check",
  giver_signature_invalid: "the giving phone's signature does not check",
  offer_digest_mismatch: 'the return does not name this offer',
  same_key_both_sides: 'one key signed both sides',
  outside_offer_window: 'it was signed outside the 30-second offer window',
  outside_trip_day: 'it was signed outside the trip day',
  roster_mismatch: 'the two phones signed different roster sizes',
  receiver_not_credentialed: 'the receiving key had no live credential for its role at that school',
  giver_not_credentialed: 'the giving key had no live credential for its role at that school',
};

/** A gate batch the seal leaves out, because the validator would refuse it: it goes to a reviewer instead. */
export interface RefusedBatch {
  tripId: string;
  batchId: string;
  phase: 'H2' | 'H3';
  schoolId: string;
  reasons: BatchRefusal[];
}

/** Every batch left out of the seal, by trip in manifest order. */
export function refusedForReview(day: CoordinatorDay, builds: TripSealBuild[]): RefusedBatch[] {
  return builds.flatMap((b, i) => {
    const tripId = day.signed.manifest.trips[i]?.tripId ?? b.redeemer.tripRef;
    return b.refused.map((r) => ({ tripId, ...r }));
  });
}

/** One line per trip (outcome, faults, batches kept and left out), then each left-out batch with its reasons. */
export function describeBuilds(day: CoordinatorDay, builds: TripSealBuild[]): string[] {
  const lines = builds.map((b, i) => {
    const t = day.signed.manifest.trips[i];
    const faults = b.datum.faults.length ? ` (${b.datum.faults.join(', ')})` : '';
    return `  ${t?.tripId}: ${b.datum.outcome}${faults}, ${b.redeemer.batches.length} batches sealed, ${b.refused.length} left out, receipts root ${b.datum.receiptsRoot.slice(0, 16)}…`;
  });
  const refused = refusedForReview(day, builds);
  if (refused.length > 0) {
    lines.push(`${refused.length} gate batch(es) left out of the seal and sent to review:`);
    for (const r of refused) {
      lines.push(`  ${r.tripId} ${r.phase} at ${r.schoolId}, batch ${r.batchId}: ${r.reasons.map((x) => `${REFUSAL_TEXT[x]} (${x})`).join('; ')}`);
    }
  }
  return lines;
}

/** Loads a day export saved to a file (the body the export route returned). */
export function readDayExportFile(path: string): CoordinatorDay {
  let body: unknown;
  try {
    body = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`could not read the day export ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseDayExport(body);
}

/**
 * Fetches the van's latest day export from the coordinator. The relayer asks
 * as a reviewer account (reviewers may read every van's manifest).
 */
export async function fetchDayExport(
  o: { apiUrl: string; vanId: string; actorId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<CoordinatorDay> {
  const url = `${o.apiUrl.replace(/\/+$/, '')}/api/vans/${encodeURIComponent(o.vanId)}/manifest`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'x-actor-id': o.actorId, 'x-role': 'reviewer' } });
  } catch (e) {
    throw new Error(`could not reach the coordinator at ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const reason = isObject(body) && typeof body.message === 'string' ? body.message : `HTTP ${res.status}`;
    const hint = res.status === 404 ? ' (export the day first: POST /api/vans/:vanId/manifest after the cutoff)' : '';
    throw new Error(`the coordinator refused the day export for ${o.vanId}: ${reason}${hint}`);
  }
  return parseDayExport(body);
}

/** One trip sealed on chain, to record on the coordinator. */
export interface SealToRecord {
  tripId: string;
  txHash: string;
  policyId: string;
  address: string;
  unit: string;
  /** The datum the trip was sealed with: what the coordinator's record must agree with. */
  datum: TripSealDatum;
}

export interface RecordedSeal {
  tripId: string;
  txHash: string;
  /** Null when the coordinator recorded it; otherwise why it did not. */
  error: string | null;
  /** Where the coordinator's record differs from the sealed datum (it fills these in from its own view). */
  differs: string[];
}

/**
 * Records each sealed trip on the coordinator (POST /api/trips/:tripId/seals/record),
 * so its seal view and the audit pages name the Cardano transaction. The
 * coordinator fills in the outcome, faults and receipts root from its own view
 * of the trip, so each answer is compared with the datum actually sealed.
 * Recording again replaces the record, so a run can always be repeated.
 */
export async function recordSeals(
  o: { apiUrl: string; actorId: string },
  seals: SealToRecord[],
  fetchImpl: typeof fetch = fetch,
): Promise<RecordedSeal[]> {
  const out: RecordedSeal[] = [];
  for (const s of seals) {
    const url = `${o.apiUrl.replace(/\/+$/, '')}/api/trips/${encodeURIComponent(s.tripId)}/seals/record`;
    const base = { tripId: s.tripId, txHash: s.txHash };
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-actor-id': o.actorId, 'x-role': 'reviewer' },
        body: JSON.stringify({ cardanoTxHash: s.txHash, cardanoPolicyId: s.policyId, cardanoAddress: s.address, cardanoUnit: s.unit }),
      });
    } catch (e) {
      out.push({ ...base, error: `could not reach the coordinator: ${e instanceof Error ? e.message : String(e)}`, differs: [] });
      continue;
    }
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = isObject(body) && typeof body.message === 'string' ? body.message : `HTTP ${res.status}`;
      out.push({ ...base, error: reason, differs: [] });
      continue;
    }
    const rec = isObject(body) && isObject(body.seal) ? body.seal : {};
    const differs: string[] = [];
    if (rec.tripRef !== s.datum.tripRef) differs.push('trip reference');
    if (rec.outcome !== s.datum.outcome) differs.push(`outcome (coordinator ${String(rec.outcome)}, sealed ${s.datum.outcome})`);
    const faults = Array.isArray(rec.faults) ? [...(rec.faults as string[])].sort().join() : '';
    if (faults !== [...s.datum.faults].sort().join()) differs.push('faults');
    if (rec.receiptsRoot !== s.datum.receiptsRoot) differs.push('receipts root');
    out.push({ ...base, error: null, differs });
  }
  return out;
}

/** One line per recorded trip for the relayer's log. */
export function describeRecorded(recorded: RecordedSeal[]): string[] {
  return recorded.map((r) =>
    r.error
      ? `  ${r.tripId}: NOT recorded on the coordinator: ${r.error}`
      : r.differs.length > 0
        ? `  ${r.tripId}: recorded, but the coordinator's view now differs from the seal in its ${r.differs.join(', ')}; the chain is what counts`
        : `  ${r.tripId}: recorded on the coordinator (${r.txHash.slice(0, 16)}…)`,
  );
}
