import type { Role } from '@proofpath/protocol';
import type { Actor } from '../api.js';

// Registers this phone's public key with the coordinator (POST /api/keys/enrol,
// the 26 Nov "keys" API contract).
//
// LOCAL FALLBACK: until the coordinator serves that endpoint, a 404 means
// "not built yet", so the record is kept on this phone only and labelled
// `local` everywhere it is shown. Any other refusal (bad key, wrong issuer)
// is a real error and is shown to the user, never hidden.

export type EnrolmentSource = 'coordinator' | 'local';

export interface EnrolmentRecord {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  status: 'active' | 'revoked';
  enrolledAt: string;
  source: EnrolmentSource;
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

/** The active enrolment for this public key, if this phone registered it. */
export function enrolmentFor(publicKeyHex: string): EnrolmentRecord | null {
  return listEnrolments().find((e) => e.publicKeyHex === publicKeyHex && e.status === 'active') ?? null;
}

function actorHeaders(actor: Actor): Record<string, string> {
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

/**
 * Registers `publicKeyHex` for `actor`. When `replacesKeyHex` is set, the old
 * key is marked revoked on this phone and the coordinator is asked to disable it.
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

  let record: EnrolmentRecord;
  if (res.ok) {
    const r = (await res.json()) as EnrolResponseBody;
    record = {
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
  } else if (res.status === 404) {
    // Endpoint not live yet: keep a clearly labelled local record.
    record = {
      keyId: `local-${actor.id}-${publicKeyHex.slice(0, 8)}`,
      actorId: actor.id,
      role: actor.role,
      publicKeyHex,
      deviceLabel: label,
      status: 'active',
      enrolledAt: new Date().toISOString(),
      source: 'local',
      ...(replacesKeyHex ? { replacesKeyHex } : {}),
    };
  } else {
    let code = `http_${res.status}`;
    let message = `The coordinator refused the key (HTTP ${res.status})`;
    try {
      const err = (await res.json()) as { error?: string; message?: string };
      if (err.error) code = err.error;
      if (err.message) message = err.message;
    } catch {
      // keep the HTTP status message
    }
    throw new EnrolError(code, message);
  }

  // One active key per actor on this phone: the replaced key (and any older
  // key for the same actor) is marked revoked, never silently deleted.
  const updated = listEnrolments()
    .filter((e) => e.publicKeyHex !== publicKeyHex)
    .map((e) =>
      e.status === 'active' && (e.publicKeyHex === replacesKeyHex || e.actorId === actor.id)
        ? { ...e, status: 'revoked' as const }
        : e,
    );
  saveEnrolments([...updated, record]);
  return record;
}