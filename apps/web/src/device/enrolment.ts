import type { Role } from '@proofpath/protocol';
import type { Actor } from '../api.js';

// Registers this phone's public key with the coordinator (POST /api/keys/enrol,
// the 26 Nov "keys" API contract).
//
// There is no local fallback: a key counts as registered only when the
// coordinator says so. Every refusal (404 replaced_key_not_found, 403
// issuer_not_authorized, 400 invalid_public_key, a missing endpoint, being
// offline) is shown to the user as an error, and nothing on the phone changes.

export interface EnrolmentRecord {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  status: 'active' | 'revoked';
  enrolledAt: string;
  /** Records saved by older builds may say 'local'; those are ignored. */
  source: 'coordinator' | 'local';
  replacesKeyHex?: string;
}

interface EnrolResponseBody {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  status: 'active' | 'revoked';
  enrolledAt: string;
}

export class EnrolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EnrolError';
  }
}

const STORAGE_KEY = 'proofpath.enrolments.v1';

export function listEnrolments(): EnrolmentRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as EnrolmentRecord[]) : [];
  } catch {
    return [];
  }
}

function saveEnrolments(list: EnrolmentRecord[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

/** The coordinator's receipt for this public key, if this phone registered it. */
export function enrolmentFor(publicKeyHex: string): EnrolmentRecord | null {
  return (
    listEnrolments().find(
      (e) => e.publicKeyHex === publicKeyHex && e.status === 'active' && e.source === 'coordinator',
    ) ?? null
  );
}

export function actorHeaders(actor: Actor): Record<string, string> {
  const headers: Record<string, string> = { 'x-actor-id': actor.id, 'x-role': actor.role };
  if (actor.schoolId) headers['x-school-id'] = actor.schoolId;
  return headers;
}

/** A readable device name to prefill the label field. */
export function guessDeviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android phone';
  if (/Windows/i.test(ua)) return 'Windows browser';
  if (/Mac OS X/i.test(ua)) return 'Mac browser';
  return 'This browser';
}

/** Plain English for the coordinator's enrolment error codes. */
function explainEnrolError(code: string, status: number, message: string): string {
  switch (code) {
    case 'issuer_not_authorized':
      return 'Your van operator or school has not approved this key yet. Ask them to approve it, then try again.';
    case 'replaced_key_not_found':
      return 'The coordinator has no record of the key being replaced, so it was not changed.';
    case 'invalid_public_key':
      return 'The coordinator rejected the key format.';
    default:
      // A bare 404 with no error code means the route itself is missing.
      if (code === 'http_404' && status === 404) {
        return 'The coordinator does not offer key registration yet (POST /api/keys/enrol not found).';
      }
      return message;
  }
}

/**
 * Registers `publicKeyHex` for `actor`. When `replacesKeyHex` is set, the
 * coordinator replaces that key. Only after the coordinator accepts is
 * anything saved on this phone.
 */
export async function enrolDeviceKey(
  actor: Actor,
  publicKeyHex: string,
  deviceLabel: string,
  replacesKeyHex?: string,
): Promise<EnrolmentRecord> {
  const label = deviceLabel.trim() || guessDeviceLabel();
  const body = {
    actorId: actor.id,
    role: actor.role,
    publicKeyHex,
    deviceLabel: label,
    ...(replacesKeyHex ? { replacesKeyHex } : {}),
  };

  let res: Response;
  try {
    res = await fetch('/api/keys/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new EnrolError('offline', 'Could not reach the coordinator. Check the connection and try again.');
  }

  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `The coordinator refused the key (HTTP ${res.status}).`;
    try {
      const err = (await res.json()) as { error?: string; message?: string };
      // Fastify's own "route not found" body uses error "Not Found"; keep the HTTP code for that.
      if (err.error && err.error !== 'Not Found') code = err.error;
      if (err.message) message = err.message;
    } catch {
      // keep the HTTP status message
    }
    throw new EnrolError(code, explainEnrolError(code, res.status, message));
  }

  const r = (await res.json()) as EnrolResponseBody;
  const record: EnrolmentRecord = {
    keyId: r.keyId,
    actorId: r.actorId,
    role: r.role,
    publicKeyHex: r.publicKeyHex,
    deviceLabel: label,
    status: r.status,
    enrolledAt: r.enrolledAt,
    source: 'coordinator',
    ...(replacesKeyHex ? { replacesKeyHex } : {}),
  };

  // The coordinator accepted: mark the replaced key (and any older key for the
  // same actor) as revoked in this phone's copy, never silently deleted.
  const updated = listEnrolments()
    .filter((e) => e.publicKeyHex !== publicKeyHex && e.source === 'coordinator')
    .map((e) =>
      e.status === 'active' && (e.publicKeyHex === replacesKeyHex || e.actorId === actor.id)
        ? { ...e, status: 'revoked' as const }
        : e,
    );
  saveEnrolments([...updated, record]);
  return record;
}