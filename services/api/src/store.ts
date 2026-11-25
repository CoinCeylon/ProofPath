import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Actor, Rider, School, StoreState, Trip, Van } from './seed.js';

export type { Actor, Rider, School, StoreState, Trip, Van } from './seed.js';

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

export interface ScopedRoster {
  trip: PublicTripMeta;
  schools: School[];
  riders: Rider[];
}

interface EncryptedEnvelope {
  version: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptState(state: StoreState, secret: string): string {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(state), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: EncryptedEnvelope = {
    version: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: encrypted.toString('hex'),
  };
  return JSON.stringify(envelope);
}

export function decryptState(raw: string, secret: string): StoreState {
  const parsed = JSON.parse(raw) as Partial<EncryptedEnvelope>;
  if (!parsed.iv || !parsed.tag || !parsed.data) {
    throw new Error('Invalid encrypted store format');
  }
  const key = deriveKey(secret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as StoreState;
}

const EMPTY_STATE: StoreState = {
  schools: [],
  vans: [],
  actors: [],
  trips: [],
};

function toPublicTripMeta(trip: Trip): PublicTripMeta {
  return {
    id: trip.id,
    date: trip.date,
    vanId: trip.vanId,
    vanLabel: trip.vanLabel,
    driverId: trip.driverId,
    schoolIds: [...trip.schoolIds],
    status: trip.status,
  };
}

export class TripStore {
  private state: StoreState;
  private readonly filePath: string | undefined;
  private readonly secret: string;

  constructor(opts: { filePath?: string | undefined; secret?: string | undefined } = {}) {
    this.filePath = opts.filePath;
    this.secret = opts.secret ?? process.env.STORE_SECRET ?? 'dev-only-local-secret-change-me';
    this.state = this.load();
  }

  private load(): StoreState {
    if (!this.filePath || !existsSync(this.filePath)) {
      return structuredClone(EMPTY_STATE);
    }
    const raw = readFileSync(this.filePath, 'utf8');
    return decryptState(raw, this.secret);
  }

  private save(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, encryptState(this.state, this.secret), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, this.filePath);
  }

  isEmpty(): boolean {
    return this.state.trips.length === 0;
  }

  seed(initialState: StoreState): void {
    this.state = structuredClone(initialState);
    this.save();
  }

  getActor(actorId: string): Actor | undefined {
    const actor = this.state.actors.find((a) => a.id === actorId);
    return actor ? structuredClone(actor) : undefined;
  }

  listActors(): Actor[] {
    return structuredClone(this.state.actors);
  }

  getSchools(): School[] {
    return structuredClone(this.state.schools);
  }

  getVans(): Van[] {
    return structuredClone(this.state.vans);
  }

  getTripsForActor(actor: Actor): ScopedTripSummary[] {
    const summaries: ScopedTripSummary[] = [];

    for (const trip of this.state.trips) {
      const scopedRiders = this.filterRiders(trip, actor);
      const visible =
        actor.role === 'reviewer' ||
        (actor.role === 'driver' && trip.driverId === actor.id) ||
        scopedRiders.length > 0;

      if (visible) {
        summaries.push({
          ...toPublicTripMeta(trip),
          riderCount: scopedRiders.length,
        });
      }
    }

    return summaries;
  }

  getRosterForActor(tripId: string, actor: Actor): ScopedRoster | undefined {
    const trip = this.state.trips.find((t) => t.id === tripId);
    if (!trip) return undefined;

    const riders = this.filterRiders(trip, actor);
    const visibleSchoolIds =
      actor.role === 'gate_staff' && actor.schoolId
        ? new Set([actor.schoolId])
        : actor.role === 'guardian'
          ? new Set(riders.map((r) => r.schoolId))
          : new Set(trip.schoolIds);

    const schools = this.state.schools.filter((s) => visibleSchoolIds.has(s.id));

    return {
      trip: toPublicTripMeta(trip),
      schools: structuredClone(schools),
      riders: structuredClone(riders),
    };
  }

  private filterRiders(trip: Trip, actor: Actor): Rider[] {
    switch (actor.role) {
      case 'guardian':
        return trip.riders.filter((r) => r.guardianIds.includes(actor.id));
      case 'gate_staff':
        return actor.schoolId ? trip.riders.filter((r) => r.schoolId === actor.schoolId) : [];
      case 'driver':
        return trip.driverId === actor.id ? trip.riders : [];
      case 'reviewer':
        return trip.riders;
      case 'collector':
        return [];
    }
  }
}