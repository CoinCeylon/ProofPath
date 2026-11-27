import type { Role } from './custody.js';
import type { GateOffer, GateReturn, StopOffer, StopReturn } from './evidence.js';
import { checkKey, REGISTRY_ROLES, type Registry, type RegistryError, type RegistryRole } from './registry.js';

// Checks the two keys of a handover pair against the credential registry:
// is each signer credentialled for the role it signed as, for this trip and
// this school. The evidence checks (verifyStopEvidence, verifyGateEvidence)
// already prove who signed; this says whether they were allowed to.
//
// Drivers and gate staff are in the registry. Guardians are enrolled with the
// coordinator and collectors prove themselves on Midnight, so their side is
// reported as `not_in_registry` for the caller to check its own way.
//
// Timing: the check uses the registry as it is now, at the handover's capture
// time. A burned key fails at once (it is no longer in the registry), while a
// day credential is judged by whether it was valid when the handover happened,
// so an offline pair synced after the substitute driver's day still counts.

export type SideStatus =
  | { status: 'valid'; issuerId: string }
  | { status: 'not_in_registry' }
  | { status: 'invalid'; error: RegistryError };

export interface HandoverKeyVerdict {
  ok: boolean;
  receiver: SideStatus;
  giver: SideStatus;
}

export interface HandoverKeyContext {
  /** The trip's schools. A driver's operator must be approved by at least one of them. */
  tripSchoolIds: readonly string[];
  /** When to judge the credentials. Defaults to the return's capture time. */
  at?: number;
}

const GATE_STOP_PREFIX = 'gate:';

const isRegistryRole = (role: Role): role is RegistryRole => (REGISTRY_ROLES as readonly string[]).includes(role);

/** The school whose gate a stop handover happens at, from a `gate:<schoolId>` stop id. */
export function gateSchoolOf(stopId: string): string | null {
  return stopId.startsWith(GATE_STOP_PREFIX) ? stopId.slice(GATE_STOP_PREFIX.length) || null : null;
}

function side(r: Registry, role: Role, publicKey: string, at: number, ctx: HandoverKeyContext, gateSchoolId: string | null): SideStatus {
  if (!isRegistryRole(role)) return { status: 'not_in_registry' };
  let schoolIds: readonly string[];
  if (role === 'gate_staff') {
    // Gate staff count only at their own school's gate, and only for a school on this trip.
    if (!gateSchoolId || !ctx.tripSchoolIds.includes(gateSchoolId)) return { status: 'invalid', error: 'wrong_school' };
    schoolIds = [gateSchoolId];
  } else {
    schoolIds = ctx.tripSchoolIds;
  }
  const res = checkKey(r, { publicKey, role, at, schoolIds });
  return res.ok ? { status: 'valid', issuerId: res.issuer.id } : { status: 'invalid', error: res.error };
}

function verdict(receiver: SideStatus, giver: SideStatus): HandoverKeyVerdict {
  return { ok: receiver.status !== 'invalid' && giver.status !== 'invalid', receiver, giver };
}

/** Stop handovers: H1, H4 and the exceptional stop events (direct drop-off, gate pickup, driver transfer). */
export function checkStopKeys(r: Registry, offer: StopOffer, ret: StopReturn, ctx: HandoverKeyContext): HandoverKeyVerdict {
  const at = ctx.at ?? ret.capturedAt;
  const gateSchoolId = gateSchoolOf(offer.stopId);
  return verdict(
    side(r, offer.receiverRole, offer.receiverKey, at, ctx, gateSchoolId),
    side(r, offer.giverRole, ret.giverKey, at, ctx, gateSchoolId),
  );
}

/** Gate batches: H2 and H3, at the batch's school. */
export function checkGateKeys(r: Registry, offer: GateOffer, ret: GateReturn, ctx: HandoverKeyContext): HandoverKeyVerdict {
  const at = ctx.at ?? ret.capturedAt;
  const gateSchoolId = offer.scope.schoolId;
  return verdict(
    side(r, offer.receiverRole, offer.receiverKey, at, ctx, gateSchoolId),
    side(r, offer.giverRole, ret.giverKey, at, ctx, gateSchoolId),
  );
}
