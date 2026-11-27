import type { Hex } from './evidence.js';

// The credential registry: which device keys may sign as a driver or as gate
// staff, and which van operators each school works with.
//
// This mirrors what lives on Cardano. Each credential is a token minted under
// its issuer's policy: a driver key under its van operator's policy, a
// gate-staff key under its school's policy. A school approves an operator by
// holding an approval token naming that operator under the school's policy.
// Revoking burns the token, so a burned credential simply isn't here.
//
// The rules below are the ones the on-chain policy enforces (step 5) and the
// coordinator relies on. The functions are pure: they return a new registry
// or a reason, and never change their input.

export const REGISTRY_ROLES = ['driver', 'gate_staff'] as const;
export type RegistryRole = (typeof REGISTRY_ROLES)[number];

export type IssuerKind = 'operator' | 'school';

/** Which kind of issuer may mint each role. An operator cannot mint gate staff, a school cannot mint drivers. */
export const ROLE_ISSUER: Readonly<Record<RegistryRole, IssuerKind>> = {
  driver: 'operator',
  gate_staff: 'school',
};

/** A day credential (substitute driver) lasts at most this long. */
export const DAY_CREDENTIAL_MAX_MS = 24 * 60 * 60 * 1000;

export interface Issuer {
  id: string;
  kind: IssuerKind;
  /** The key that controls this issuer's policy and signs its actions. */
  publicKey: Hex;
}

export interface Credential {
  issuerId: string;
  role: RegistryRole;
  /** The device key this credential vouches for. */
  publicKey: Hex;
  mintedAt: number;
  /** Day credentials only: no longer valid from this time. Standing credentials have none. */
  expiresAt?: number;
}

export interface Approval {
  schoolId: string;
  operatorId: string;
  approvedAt: number;
}

export interface Registry {
  issuers: readonly Issuer[];
  credentials: readonly Credential[];
  approvals: readonly Approval[];
}

export const EMPTY_REGISTRY: Registry = { issuers: [], credentials: [], approvals: [] };

/** Stable error codes, so the coordinator and API can map them. */
export type RegistryError =
  | 'unknown_issuer'
  | 'issuer_cannot_mint_role'
  | 'key_already_registered'
  | 'day_credential_not_driver'
  | 'day_credential_expired'
  | 'day_credential_too_long'
  | 'not_registered'
  | 'not_credential_issuer'
  | 'approver_not_school'
  | 'approved_not_operator'
  | 'already_approved'
  | 'not_approved'
  | 'wrong_role'
  | 'wrong_issuer'
  | 'not_yet_valid'
  | 'expired'
  | 'wrong_school'
  | 'operator_not_approved';

export type RegistryResult = { ok: true; registry: Registry } | { ok: false; error: RegistryError };

const fail = (error: RegistryError): { ok: false; error: RegistryError } => ({ ok: false, error });
const issuer = (r: Registry, id: string) => r.issuers.find((i) => i.id === id);

// ---------------------------------------------------------------- issuer actions

export interface MintRequest {
  role: RegistryRole;
  publicKey: Hex;
  at: number;
  /** Set for a day credential. Drivers only, later than `at` and at most 24 hours after it. */
  expiresAt?: number;
}

/**
 * Issuer mint: an operator mints a driver credential, a school mints a
 * gate-staff credential. One key holds at most one credential, so a key can
 * never sign as two roles. A day credential is a driver credential with an expiry.
 */
export function mintCredential(r: Registry, issuerId: string, req: MintRequest): RegistryResult {
  const iss = issuer(r, issuerId);
  if (!iss) return fail('unknown_issuer');
  if (ROLE_ISSUER[req.role] !== iss.kind) return fail('issuer_cannot_mint_role');
  if (r.credentials.some((c) => c.publicKey === req.publicKey)) return fail('key_already_registered');
  if (req.expiresAt !== undefined) {
    if (req.role !== 'driver') return fail('day_credential_not_driver');
    if (req.expiresAt <= req.at) return fail('day_credential_expired');
    if (req.expiresAt - req.at > DAY_CREDENTIAL_MAX_MS) return fail('day_credential_too_long');
  }
  const credential: Credential = {
    issuerId,
    role: req.role,
    publicKey: req.publicKey,
    mintedAt: req.at,
    ...(req.expiresAt !== undefined ? { expiresAt: req.expiresAt } : {}),
  };
  return { ok: true, registry: { ...r, credentials: [...r.credentials, credential] } };
}

/** Burn: only the issuer that minted a credential can revoke it. Used for lost phones, staff turnover and re-enrolment. */
export function burnCredential(r: Registry, issuerId: string, publicKey: Hex): RegistryResult {
  const cred = r.credentials.find((c) => c.publicKey === publicKey);
  if (!cred) return fail('not_registered');
  if (cred.issuerId !== issuerId) return fail('not_credential_issuer');
  return { ok: true, registry: { ...r, credentials: r.credentials.filter((c) => c !== cred) } };
}

/** School approval: a school records that it works with a van operator. */
export function approveOperator(r: Registry, schoolId: string, operatorId: string, at: number): RegistryResult {
  const school = issuer(r, schoolId);
  const operator = issuer(r, operatorId);
  if (!school || !operator) return fail('unknown_issuer');
  if (school.kind !== 'school') return fail('approver_not_school');
  if (operator.kind !== 'operator') return fail('approved_not_operator');
  if (r.approvals.some((a) => a.schoolId === schoolId && a.operatorId === operatorId)) return fail('already_approved');
  return { ok: true, registry: { ...r, approvals: [...r.approvals, { schoolId, operatorId, approvedAt: at }] } };
}

/** Removing an approval invalidates all of that operator's driver credentials for this school at once. */
export function removeApproval(r: Registry, schoolId: string, operatorId: string): RegistryResult {
  const school = issuer(r, schoolId);
  if (!school) return fail('unknown_issuer');
  if (school.kind !== 'school') return fail('approver_not_school');
  const kept = r.approvals.filter((a) => !(a.schoolId === schoolId && a.operatorId === operatorId));
  if (kept.length === r.approvals.length) return fail('not_approved');
  return { ok: true, registry: { ...r, approvals: kept } };
}

// ---------------------------------------------------------------- checking a key

export interface KeyCheck {
  publicKey: Hex;
  /** The role the key is signing as. */
  role: RegistryRole;
  /** When the check applies, normally now. */
  at: number;
  /**
   * The schools this handover concerns. A driver is valid if their operator
   * is approved by at least one of them (the trip's schools); gate staff must
   * belong to one of them (the batch's school).
   */
  schoolIds: readonly string[];
}

export type KeyCheckResult = { ok: true; credential: Credential; issuer: Issuer } | { ok: false; error: RegistryError };

/** Whether a device key may sign as `role` for these schools at `at`, by the current registry. */
export function checkKey(r: Registry, check: KeyCheck): KeyCheckResult {
  const cred = r.credentials.find((c) => c.publicKey === check.publicKey);
  if (!cred) return fail('not_registered');
  if (cred.role !== check.role) return fail('wrong_role');
  // Re-checked here because the registry may be read from chain state, not built by mintCredential.
  const iss = issuer(r, cred.issuerId);
  if (!iss || iss.kind !== ROLE_ISSUER[cred.role]) return fail('wrong_issuer');
  if (check.at < cred.mintedAt) return fail('not_yet_valid');
  if (cred.expiresAt !== undefined && check.at >= cred.expiresAt) return fail('expired');

  if (cred.role === 'gate_staff') {
    if (!check.schoolIds.includes(iss.id)) return fail('wrong_school');
  } else if (!r.approvals.some((a) => a.operatorId === iss.id && check.schoolIds.includes(a.schoolId))) {
    return fail('operator_not_approved');
  }
  return { ok: true, credential: cred, issuer: iss };
}
