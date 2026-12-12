import type { IssuerKind, Role, SignedRegistryAction } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { actorHeaders } from './device/enrolment.js';

// The coordinator's credential registry and key records. The coordinator is
// the only authority on who holds a credential: every status this app shows
// comes from these calls, never from anything kept in the browser.
//
//   GET  /api/registry          issuers, approved operators, credentials
//   GET  /api/keys              the signed-in actor's own enrolled keys
//   POST /api/registry/actions  submit one issuer-signed action

export interface RegistryIssuer {
  id: string;
  kind: IssuerKind;
  publicKey: string;
}

export interface RegistryCredential {
  keyId: string;
  actorId: string;
  role: Role;
  issuerId: string;
  publicKeyHex: string;
  status: 'active' | 'revoked' | 'expired';
  mintedAt: string;
  expiresAt?: string;
}

export interface RegistrySnapshot {
  issuers: RegistryIssuer[];
  approvedOperators: { schoolId: string; operatorId: string; approvedAt: string }[];
  credentials: RegistryCredential[];
}

export interface EnrolledKey {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  issuerId?: string;
  status: 'active' | 'disabled' | 'revoked';
  enrolledAt: string;
}

export class CoordinatorError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CoordinatorError';
  }
}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new CoordinatorError('offline', 0, 'No connection. Check your internet and try again.');
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `The coordinator answered HTTP ${res.status}.`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (body.error && body.error !== 'Not Found') code = body.error;
      if (body.message) message = body.message;
    } catch {
      // keep the HTTP status message
    }
    throw new CoordinatorError(code, res.status, message);
  }
  return (await res.json()) as T;
}

export function fetchRegistry(actor: Actor): Promise<RegistrySnapshot> {
  return call<RegistrySnapshot>('/api/registry', { headers: actorHeaders(actor) });
}

export async function fetchMyKeys(actor: Actor): Promise<EnrolledKey[]> {
  return (await call<{ keys: EnrolledKey[] }>('/api/keys', { headers: actorHeaders(actor) })).keys;
}

export async function submitRegistryAction(signed: SignedRegistryAction): Promise<string> {
  const r = await call<{ ok: true; actionId: string }>('/api/registry/actions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signedAction: signed }),
  });
  return r.actionId;
}

// ---------------------------------------------------------------- one key's status

export type KeyCheck<T> = { state: 'found'; value: T } | { state: 'missing' } | { state: 'unavailable'; message: string };

/** The coordinator's credential for this key, if any. */
export async function checkCredential(actor: Actor, publicKeyHex: string): Promise<KeyCheck<RegistryCredential>> {
  try {
    const reg = await fetchRegistry(actor);
    const cred = reg.credentials.find((c) => c.publicKeyHex === publicKeyHex);
    return cred ? { state: 'found', value: cred } : { state: 'missing' };
  } catch (e) {
    return { state: 'unavailable', message: e instanceof Error ? e.message : String(e) };
  }
}

/** The coordinator's enrolment record for this key under the signed-in actor, if any. */
export async function checkEnrolment(actor: Actor, publicKeyHex: string): Promise<KeyCheck<EnrolledKey>> {
  try {
    const keys = await fetchMyKeys(actor);
    const key = keys.find((k) => k.publicKeyHex === publicKeyHex);
    return key ? { state: 'found', value: key } : { state: 'missing' };
  } catch (e) {
    return { state: 'unavailable', message: e instanceof Error ? e.message : String(e) };
  }
}