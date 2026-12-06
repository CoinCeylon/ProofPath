import { readFileSync } from 'node:fs';
import { checkDayManifest, type Hex, type ManifestError, type SignedDayManifest, type TripDayEvidence } from '@proofpath/protocol';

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
