import type { Holder, Phase, Role } from '@proofpath/protocol';

export interface School {
  id: string;
  name: string;
}

export interface Van {
  id: string;
  label: string;
  operatorId: string;
  driverId: string;
  schoolIds: string[];
}

export interface Actor {
  id: string;
  role: Role;
  displayName: string;
  schoolId?: string | undefined;
  vanId?: string | undefined;
}

export interface Rider {
  id: string;
  saltedRef: string;
  displayName: string;
  grade: string;
  schoolId: string;
  guardianIds: string[];
  currentHolder: Holder;
  planVersion: number;
  expectedStages: Phase[];
  lastReceiptHash: string | null;
}

export interface PublicTripMeta {
  id: string;
  date: string;
  vanId: string;
  vanLabel: string;
  driverId: string;
  schoolIds: string[];
  status: 'open' | 'closed';
}

export interface ScopedTripSummary extends PublicTripMeta {
  riderCount: number;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  protocolVersion: number;
}

export interface DemoActorsResponse {
  actors: Actor[];
  schools: School[];
  vans: Van[];
}

export interface TripsResponse {
  actor: Actor;
  trips: ScopedTripSummary[];
}

export interface RosterResponse {
  actor: Actor;
  trip: PublicTripMeta;
  schools: School[];
  riders: Rider[];
}

export interface StagingStatus {
  publicOrigin: string | null;
  httpsReady: boolean;
  pushConfigured: boolean;
  vapidPublicKey: string | null;
  smsMode: 'live' | 'mock';
  smsConfigured: boolean;
  hasTestRecipient: boolean;
  blockers: string[];
}

function actorHeaders(actor: Actor): Record<string, string> {
  const headers: Record<string, string> = {
    'x-actor-id': actor.id,
    'x-role': actor.role,
  };
  if (actor.schoolId) {
    headers['x-school-id'] = actor.schoolId;
  }
  return headers;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    // The browser's own text ("Failed to fetch") means nothing to a driver or parent.
    throw new Error('No connection. Check your internet and try again.');
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { message?: string; error?: string };
      if (body.message) detail = body.message;
      else if (body.error) detail = body.error;
    } catch {
      // keep HTTP status text
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return fetchJson<HealthResponse>('/api/health');
}

export function fetchDemoActors(): Promise<DemoActorsResponse> {
  return fetchJson<DemoActorsResponse>('/api/demo/actors');
}

export function fetchTrips(actor: Actor): Promise<TripsResponse> {
  return fetchJson<TripsResponse>('/api/trips', {
    headers: actorHeaders(actor),
  });
}

export function fetchRoster(actor: Actor, tripId: string): Promise<RosterResponse> {
  return fetchJson<RosterResponse>(`/api/trips/${encodeURIComponent(tripId)}/roster`, {
    headers: actorHeaders(actor),
  });
}

/** Whether Developer mode's Reset Server is turned on (RESET_CODE on the coordinator). */
export function fetchServerResetStatus(): Promise<{ enabled: boolean }> {
  return fetchJson<{ enabled: boolean }>('/api/dev/reset');
}

/** Puts the coordinator back to the trip's seed: every handover, case and linked phone is cleared. */
export function resetServer(code: string): Promise<{ reset: true; trips: string[] }> {
  return fetchJson<{ reset: true; trips: string[] }>('/api/dev/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
}

export function fetchStagingConfig(): Promise<StagingStatus> {
  return fetchJson<StagingStatus>('/api/staging/config');
}