import { createHash, createPrivateKey, createSign, randomBytes } from 'node:crypto';
import type { EventKind, Phase } from '@proofpath/protocol';
import type { StagingConfig } from './config.js';
import type {
  Actor,
  AlertAckTokenRecord,
  AlertDeliveryRecord,
  CustodyAlert,
  PushSubscriptionRecord,
  Rider,
  StoreErrorResult,
  StoreState,
  TripStore,
  WatchdogWindow,
} from './store.js';

export interface OutboundDeliveryOutcome {
  status: 'sent' | 'failed' | 'simulated' | 'skipped';
  mode: 'live' | 'mock';
  error?: string | undefined;
  note?: string | undefined;
}

export type SmsDispatcher = (recipientPhone: string, message: string) => Promise<OutboundDeliveryOutcome>;

export type PushDispatcher = (
  subscription: PushSubscriptionRecord,
  payload: { alertId: string; tier: 1 | 2 | 3; kind: CustodyAlert['kind']; summary: string },
  opts: { ttlSeconds: number; urgency: 'normal' | 'high' },
) => Promise<OutboundDeliveryOutcome>;

export interface AlertServiceOptions {
  stagingConfig: StagingConfig;
  escalationTimeoutMs?: number | undefined;
  ackTokenTtlMs?: number | undefined;
  smsDispatcher?: SmsDispatcher | undefined;
  pushDispatcher?: PushDispatcher | undefined;
  onError?: ((err: unknown) => void) | undefined;
}

const DEFAULT_ESCALATION_MS = 5 * 60_000; // 5 minutes
const DEFAULT_ACK_TTL_MS = 6 * 60 * 60_000; // 6 hours (matches critical push TTL)
const ROUTINE_PUSH_TTL_S = 30 * 60; // 30 minutes
const CRITICAL_PUSH_TTL_S = 6 * 60 * 60; // 6 hours

function hashAckToken(rawToken: string): string {
  return createHash('sha256').update(`proofpath/ack-token/v1\n${rawToken}`).digest('hex');
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Builds an RFC 8292 ES256 VAPID Authorization header using Node's built-in crypto. */
function buildVapidAuthHeader(
  endpoint: string,
  vapidPublicKey: string,
  vapidPrivateKey: string,
  vapidSubject: string,
  nowMs: number,
): string {
  const audience = new URL(endpoint).origin;
  const header = toBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = toBase64Url(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(nowMs / 1000) + 12 * 3600,
      sub: vapidSubject,
    }),
  );
  const unsigned = `${header}.${claims}`;

  const pubBytes = Buffer.from(vapidPublicKey, 'base64url');
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('Invalid uncompressed P-256 VAPID public key');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: pubBytes.subarray(1, 33).toString('base64url'),
    y: pubBytes.subarray(33, 65).toString('base64url'),
    d: vapidPrivateKey,
  };
  const keyObj = createPrivateKey({ key: jwk, format: 'jwk' });
  const signer = createSign('SHA256');
  signer.update(unsigned);
  const sig = signer.sign({ key: keyObj, dsaEncoding: 'ieee-p1363' });
  const jwt = `${unsigned}.${sig.toString('base64url')}`;
  return `vapid t=${jwt}, k=${vapidPublicKey}`;
}

export function createDefaultSmsDispatcher(config: StagingConfig): SmsDispatcher {
  return async (recipientPhone: string, message: string): Promise<OutboundDeliveryOutcome> => {
    if (config.smsProvider === 'textlk' && config.smsApiKey) {
      try {
        const res = await fetch('https://app.text.lk/api/v3/sms/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.smsApiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            recipient: recipientPhone,
            sender_id: config.smsSenderId,
            type: 'plain',
            message,
          }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            status: 'failed',
            mode: 'live',
            error: `Text.lk HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`,
          };
        }
        return { status: 'sent', mode: 'live', note: 'Dispatched via Text.lk' };
      } catch (err) {
        return {
          status: 'failed',
          mode: 'live',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    return {
      status: 'simulated',
      mode: 'mock',
      note: 'Simulated SMS (live gateway not configured)',
    };
  };
}

export function createDefaultPushDispatcher(config: StagingConfig, clock: () => number): PushDispatcher {
  return async (subscription, _payload, opts): Promise<OutboundDeliveryOutcome> => {
    if (!config.vapidPublicKey || !config.vapidPrivateKey || !config.vapidSubject) {
      return {
        status: 'skipped',
        mode: 'mock',
        error: 'vapid_not_configured',
        note: 'Web Push skipped (VAPID keys not configured)',
      };
    }
    try {
      const authHeader = buildVapidAuthHeader(
        subscription.endpoint,
        config.vapidPublicKey,
        config.vapidPrivateKey,
        config.vapidSubject,
        clock(),
      );
      // Sends a standards-compliant tickle push (no plaintext child PII in unencrypted payload);
      // the PWA service worker fetches full details from GET /api/alerts upon wake.
      const res = await fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          TTL: String(opts.ttlSeconds),
          Urgency: opts.urgency,
          Authorization: authHeader,
          'Content-Length': '0',
        },
      });
      if (!res.ok) {
        return {
          status: 'failed',
          mode: 'live',
          error: `Push service HTTP ${res.status}`,
        };
      }
      return { status: 'sent', mode: 'live', note: `Push accepted (HTTP ${res.status})` };
    } catch (err) {
      return {
        status: 'failed',
        mode: 'live',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
}

/** Strips internal ack token hashes before returning alerts over any HTTP endpoint. */
function sanitizeAlertForRead(alert: CustodyAlert): CustodyAlert {
  const { ackTokens: _tokens, ...safe } = structuredClone(alert);
  return safe;
}

/**
 * Atomically marks open alerts linked to a resolved case as acknowledged and cancels Tier 3 escalation.
 * Called inside `IncidentService.resolveCase`'s transaction so alert closure and case resolution stay atomic.
 */
export function closeAlertsForResolvedCase(
  state: StoreState,
  params: {
    caseId: string;
    tripId: string;
    riderId: string | null;
    caseKind: string;
    resolvedBy: string;
    nowIso: string;
  },
): string[] {
  const closedIds: string[] = [];
  const openCasesRemaining = (state.cases ?? []).filter(
    (c) => c.tripId === params.tripId && c.status === 'open' && c.id !== params.caseId,
  );

  for (const alert of state.alerts ?? []) {
    if (alert.tripId !== params.tripId) continue;
    if (alert.status !== 'open' && alert.status !== 'escalated') continue;

    const hasRemainingOpenRiderCases =
      alert.riderIds.length > 0 &&
      alert.riderIds.some((rId) =>
        openCasesRemaining.some(
          (c) =>
            c.riderId === rId &&
            (alert.kind === 'sweep_failure'
              ? c.kind === 'sweep_blocked'
              : alert.kind === 'gate_mismatch' || alert.kind === 'parent_conflict'
                ? c.kind === 'gate_mismatch' || c.kind === 'parent_conflict'
                : false),
        ),
      );
    const directlyLinked = alert.caseId === params.caseId && !hasRemainingOpenRiderCases;
    const sweepFullyResolved =
      alert.kind === 'sweep_failure' &&
      params.caseKind === 'sweep_blocked' &&
      alert.riderIds.every(
        (rId) => !openCasesRemaining.some((c) => c.kind === 'sweep_blocked' && c.riderId === rId),
      );
    const mismatchFullyResolved =
      (alert.kind === 'gate_mismatch' || alert.kind === 'parent_conflict') &&
      params.riderId !== null &&
      alert.riderIds.includes(params.riderId) &&
      alert.riderIds.every(
        (rId) =>
          !openCasesRemaining.some(
            (c) => (c.kind === 'gate_mismatch' || c.kind === 'parent_conflict') && c.riderId === rId,
          ),
      );

    if (directlyLinked || sweepFullyResolved || mismatchFullyResolved) {
      alert.status = 'acknowledged';
      alert.dutyAlarm = false;
      alert.ackUsed = true;
      alert.escalationCancelled = true;
      alert.acknowledgedAt = params.nowIso;
      alert.acknowledgedBy = params.resolvedBy;
      alert.acknowledgedChannel = 'case_resolution';
      for (const tok of alert.ackTokens ?? []) {
        tok.used = true;
      }
      for (const d of alert.deliveries) {
        if (d.channel === 'duty_alarm' && d.status === 'pending') {
          d.status = 'acknowledged';
          d.updatedAt = params.nowIso;
        }
      }
      closedIds.push(alert.id);
    }
  }

  return closedIds;
}

export class AlertService {
  private readonly store: TripStore;
  private readonly stagingConfig: StagingConfig;
  private readonly escalationTimeoutMs: number;
  private readonly ackTokenTtlMs: number;
  private readonly smsDispatcher: SmsDispatcher;
  private readonly pushDispatcher: PushDispatcher;
  private readonly onError: ((err: unknown) => void) | undefined;

  private watchdogTimer: ReturnType<typeof setInterval> | undefined;
  private tickRunning = false;
  private readonly inflightDeliveries = new Set<Promise<void>>();

  constructor(store: TripStore, opts: AlertServiceOptions) {
    this.store = store;
    this.stagingConfig = opts.stagingConfig;
    this.escalationTimeoutMs = opts.escalationTimeoutMs ?? DEFAULT_ESCALATION_MS;
    this.ackTokenTtlMs = opts.ackTokenTtlMs ?? DEFAULT_ACK_TTL_MS;
    this.smsDispatcher = opts.smsDispatcher ?? createDefaultSmsDispatcher(opts.stagingConfig);
    this.pushDispatcher = opts.pushDispatcher ?? createDefaultPushDispatcher(opts.stagingConfig, () => store.now());
    this.onError = opts.onError;
  }

  /** Starts the server-side periodic timer for missed-window alarms and Tier 3 escalations. */
  startWatchdogTimer(intervalMs = 15_000): void {
    this.stopWatchdogTimer();
    if (intervalMs <= 0) return;
    this.watchdogTimer = setInterval(() => {
      if (this.tickRunning) return;
      this.tickRunning = true;
      try {
        this.evaluateWatchdogsAndEscalations();
      } catch (err) {
        this.onError?.(err);
      } finally {
        this.tickRunning = false;
      }
    }, intervalMs);
    this.watchdogTimer.unref();
  }

  stopWatchdogTimer(): void {
    if (this.watchdogTimer !== undefined) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = undefined;
    }
  }

  /** Waits for any in-flight async push/SMS dispatches to persist their final sent/failed outcome. */
  async flushPendingDeliveries(): Promise<void> {
    while (this.inflightDeliveries.size > 0) {
      await Promise.allSettled([...this.inflightDeliveries]);
    }
  }

  private trackDelivery(
    alertId: string,
    deliveryId: string,
    work: () => Promise<OutboundDeliveryOutcome>,
  ): void {
    const task = (async () => {
      let outcome: OutboundDeliveryOutcome;
      try {
        outcome = await work();
      } catch (err) {
        outcome = {
          status: 'failed',
          mode: 'live',
          error: err instanceof Error ? err.message : String(err),
        };
      }
      const updatedAt = new Date(this.store.now()).toISOString();
      try {
        this.store.transact((state) => {
          const alert = (state.alerts ?? []).find((a) => a.id === alertId);
          const rec = alert?.deliveries.find((d) => d.id === deliveryId);
          if (!rec) return;
          rec.status = outcome.status;
          rec.mode = outcome.mode;
          rec.updatedAt = updatedAt;
          if (outcome.error !== undefined) rec.error = outcome.error;
          if (outcome.note !== undefined) rec.note = outcome.note;
        });
      } catch (err) {
        this.onError?.(err);
      }
    })();

    this.inflightDeliveries.add(task);
    void task.finally(() => {
      this.inflightDeliveries.delete(task);
    });
  }

  /** Registers or updates a Web Push subscription for the authenticated actor. */
  registerPushSubscription(
    actor: Actor,
    input: { endpoint: string; p256dh: string; auth: string; deviceLabel?: string | undefined },
  ): PushSubscriptionRecord {
    const nowIso = new Date(this.store.now()).toISOString();
    return this.store.transact((state) => {
      const subs = (state.pushSubscriptions ??= []);
      const existing = subs.find((s) => s.actorId === actor.id && s.endpoint === input.endpoint);
      if (existing) {
        existing.p256dh = input.p256dh;
        existing.auth = input.auth;
        existing.updatedAt = nowIso;
        if (input.deviceLabel !== undefined) existing.deviceLabel = input.deviceLabel;
        return structuredClone(existing);
      }
      const created: PushSubscriptionRecord = {
        id: `sub-${String(subs.length + 1).padStart(4, '0')}`,
        actorId: actor.id,
        role: actor.role,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        ...(input.deviceLabel !== undefined ? { deviceLabel: input.deviceLabel } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      subs.push(created);
      return structuredClone(created);
    });
  }

  /** Updates an actor's SMS phone and/or Tier 3 next-contact phone number. */
  updateActorContact(
    caller: Actor,
    input: { actorId: string; phone?: string | undefined; nextContactPhone?: string | undefined },
  ): { ok: true; actor: Actor } | StoreErrorResult {
    if (caller.role !== 'reviewer' && caller.id !== input.actorId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Actors may only update their own contact phone numbers',
      };
    }

    return this.store.transact((state) => {
      const target = state.actors.find((a) => a.id === input.actorId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'unknown_actor', message: `Unknown actor: ${input.actorId}` };
      }
      if (input.phone !== undefined) target.phone = input.phone.trim();
      if (input.nextContactPhone !== undefined) target.nextContactPhone = input.nextContactPhone.trim();
      return { ok: true, actor: structuredClone(target) };
    });
  }

  listSubscriptionsForActor(actor: Actor): PushSubscriptionRecord[] {
    const subs = this.store.readState().pushSubscriptions ?? [];
    if (actor.role === 'reviewer') return subs;
    return subs.filter((s) => s.actorId === actor.id);
  }

  /** Configures expected handover deadline windows for server-side watchdog monitoring. */
  setWatchdogWindows(
    caller: Actor,
    tripId: string,
    windows: { phase: Phase; schoolId?: string | undefined; deadlineAtMs: number; nextContactPhone?: string | undefined }[],
  ): { ok: true; windows: WatchdogWindow[] } | StoreErrorResult {
    if (caller.role !== 'reviewer' && caller.role !== 'gate_staff' && caller.role !== 'driver') {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Only reviewers, gate staff or drivers may configure watchdog windows',
      };
    }

    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${tripId}` };
    }

    const created = this.store.transact((state) => {
      const existing = (state.watchdogWindows ??= []).filter((w) => w.tripId !== tripId);
      const next: WatchdogWindow[] = windows.map((w, idx) => ({
        id: `wd-${tripId}-${w.phase.toLowerCase()}-${idx + 1}`,
        tripId,
        phase: w.phase,
        ...(w.schoolId !== undefined ? { schoolId: w.schoolId } : {}),
        deadlineAtMs: w.deadlineAtMs,
        ...(w.nextContactPhone !== undefined ? { nextContactPhone: w.nextContactPhone } : {}),
        triggered: false,
      }));
      state.watchdogWindows = [...existing, ...next];
      return structuredClone(next);
    });

    return { ok: true, windows: created };
  }

  /** Tier 1 (Routine): dispatches Web Push to each guardian's registered subscription(s) and records real outcome. */
  notifyRoutineHandover(params: {
    tripId: string;
    event: EventKind;
    riderIds: string[];
    summary: string;
  }): CustodyAlert {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();

    const jobs: { deliveryId: string; sub: PushSubscriptionRecord }[] = [];

    const alert = this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === params.tripId);
      const riders = trip ? trip.riders.filter((r) => params.riderIds.includes(r.id)) : [];
      const guardianIds = [...new Set(riders.flatMap((r) => r.guardianIds))];
      const schoolIds = [...new Set(riders.map((r) => r.schoolId))];
      const subs = state.pushSubscriptions ?? [];

      const alerts = (state.alerts ??= []);
      const alertId = `alert-${String(alerts.length + 1).padStart(4, '0')}`;
      const deliveries: AlertDeliveryRecord[] = [];
      let seq = 0;

      for (const gid of guardianIds) {
        const actorSubs = subs.filter((s) => s.actorId === gid);
        if (actorSubs.length === 0) {
          deliveries.push({
            id: `${alertId}-d${++seq}`,
            channel: 'web_push',
            recipientActorId: gid,
            urgency: 'normal',
            ttlSeconds: ROUTINE_PUSH_TTL_S,
            status: 'skipped',
            mode: 'mock',
            sentAt: nowIso,
            error: 'no_push_subscription',
          });
        } else {
          for (const sub of actorSubs) {
            const deliveryId = `${alertId}-d${++seq}`;
            deliveries.push({
              id: deliveryId,
              channel: 'web_push',
              recipientActorId: gid,
              destination: sub.endpoint,
              urgency: 'normal',
              ttlSeconds: ROUTINE_PUSH_TTL_S,
              status: 'pending',
              mode: 'live',
              sentAt: nowIso,
            });
            jobs.push({ deliveryId, sub: structuredClone(sub) });
          }
        }
      }

      const created: CustodyAlert = {
        id: alertId,
        tripId: params.tripId,
        schoolIds,
        riderIds: [...params.riderIds],
        tier: 1,
        kind: 'routine_handover',
        event: params.event,
        status: 'delivered',
        dutyAlarm: false,
        summary: params.summary,
        targetActorIds: guardianIds,
        guardianActorIds: guardianIds,
        deliveries,
        createdAt: nowIso,
      };
      alerts.push(created);
      return sanitizeAlertForRead(created);
    });

    for (const job of jobs) {
      this.trackDelivery(alert.id, job.deliveryId, () =>
        this.pushDispatcher(
          job.sub,
          { alertId: alert.id, tier: 1, kind: 'routine_handover', summary: params.summary },
          { ttlSeconds: ROUTINE_PUSH_TTL_S, urgency: 'normal' },
        ),
      );
    }

    return alert;
  }

  /**
   * Substitute-driver alert emitted after a verified `driver_transfer` handover (e.g. van breakdown).
   * Notifies affected guardians, school gate staff, and both drivers via recorded Web Push deliveries.
   */
  notifySubstituteDriver(params: {
    tripId: string;
    riderIds: string[];
    fromDriverId: string | null;
    toDriverId: string;
    summary: string;
  }): CustodyAlert {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();
    const jobs: { deliveryId: string; sub: PushSubscriptionRecord }[] = [];

    const alert = this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === params.tripId);
      const riders = trip ? trip.riders.filter((r) => params.riderIds.includes(r.id)) : [];
      const guardianIds = [...new Set(riders.flatMap((r) => r.guardianIds))];
      const schoolIds = [...new Set(riders.map((r) => r.schoolId))];
      const gateStaffIds = state.actors
        .filter((a) => a.role === 'gate_staff' && a.schoolId !== undefined && schoolIds.includes(a.schoolId))
        .map((a) => a.id);
      const targetActorIds = [
        ...new Set([
          ...guardianIds,
          ...gateStaffIds,
          ...(params.fromDriverId ? [params.fromDriverId] : []),
          params.toDriverId,
        ]),
      ];

      const subs = state.pushSubscriptions ?? [];
      const alerts = (state.alerts ??= []);
      const alertId = `alert-${String(alerts.length + 1).padStart(4, '0')}`;
      const deliveries: AlertDeliveryRecord[] = [];
      let seq = 0;

      for (const actorId of targetActorIds) {
        const actorSubs = subs.filter((s) => s.actorId === actorId);
        if (actorSubs.length === 0) {
          deliveries.push({
            id: `${alertId}-d${++seq}`,
            channel: 'web_push',
            recipientActorId: actorId,
            urgency: 'high',
            ttlSeconds: ROUTINE_PUSH_TTL_S,
            status: 'skipped',
            mode: 'mock',
            sentAt: nowIso,
            error: 'no_push_subscription',
          });
        } else {
          for (const sub of actorSubs) {
            const deliveryId = `${alertId}-d${++seq}`;
            deliveries.push({
              id: deliveryId,
              channel: 'web_push',
              recipientActorId: actorId,
              destination: sub.endpoint,
              urgency: 'high',
              ttlSeconds: ROUTINE_PUSH_TTL_S,
              status: 'pending',
              mode: 'live',
              sentAt: nowIso,
            });
            jobs.push({ deliveryId, sub: structuredClone(sub) });
          }
        }
      }

      const created: CustodyAlert = {
        id: alertId,
        tripId: params.tripId,
        schoolIds,
        riderIds: [...params.riderIds],
        tier: 1,
        kind: 'substitute_driver',
        event: 'driver_transfer',
        status: 'delivered',
        dutyAlarm: false,
        summary: params.summary,
        targetActorIds,
        holderActorIds: [params.toDriverId],
        guardianActorIds: guardianIds,
        deliveries,
        createdAt: nowIso,
      };
      alerts.push(created);
      return sanitizeAlertForRead(created);
    });

    for (const job of jobs) {
      this.trackDelivery(alert.id, job.deliveryId, () =>
        this.pushDispatcher(
          job.sub,
          { alertId: alert.id, tier: 1, kind: 'substitute_driver', summary: params.summary },
          { ttlSeconds: ROUTINE_PUSH_TTL_S, urgency: 'high' },
        ),
      );
    }

    return alert;
  }

  /**
   * Sends a single-use guardian OTP strictly through the outbound SMS dispatcher
   * (never persisted in plaintext and never exposed in HTTP API responses).
   */
  async sendGuardianOtpSms(params: {
    guardianActorId: string;
    message: string;
  }): Promise<{ outcome: OutboundDeliveryOutcome; maskedPhone: string | null }> {
    const snap = this.store.readState();
    const guardian = snap.actors.find((a) => a.id === params.guardianActorId);
    const phone = guardian?.phone ?? this.stagingConfig.smsTestRecipient ?? null;
    if (!phone) {
      return {
        outcome: {
          status: 'skipped',
          mode: 'mock',
          error: 'no_phone_number',
        },
        maskedPhone: null,
      };
    }
    try {
      const outcome = await this.smsDispatcher(phone, params.message);
      return { outcome, maskedPhone: `***${phone.slice(-4)}` };
    } catch (err) {
      return {
        outcome: {
          status: 'failed',
          mode: 'live',
          error: err instanceof Error ? err.message : String(err),
        },
        maskedPhone: `***${phone.slice(-4)}`,
      };
    }
  }

  /**
   * Tier 2 (Critical): missed window, gate list mismatch, parent conflict, or end-of-route sweep failure.
   * - Routes duty alarm (status `pending` until acked), real Web Push, and per-recipient SMS.
   * - Generates a separate scoped single-use ack token per recipient, stores ONLY its SHA-256 hash,
   *   and transmits the raw ack URL ONLY inside that recipient's outbound SMS (never inside delivery logs or GET /api/alerts).
   */
  raiseCriticalAlert(params: {
    tripId: string;
    kind: 'missed_window' | 'gate_mismatch' | 'parent_conflict' | 'sweep_failure';
    event?: EventKind | undefined;
    riderIds: string[];
    schoolIds?: string[] | undefined;
    holderActorIds: string[];
    expectedReceiverActorIds: string[];
    summary: string;
    caseId?: string | undefined;
    nextContactPhone?: string | undefined;
  }): CustodyAlert {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();
    const ackExpiresAtMs = now + this.ackTokenTtlMs;
    const escalationDueAtMs = now + this.escalationTimeoutMs;

    const pushJobs: { deliveryId: string; sub: PushSubscriptionRecord }[] = [];
    const smsJobs: { deliveryId: string; phone: string; message: string }[] = [];

    const alert = this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === params.tripId);
      const riders: Rider[] = trip
        ? params.riderIds.length > 0
          ? trip.riders.filter((r) => params.riderIds.includes(r.id))
          : trip.riders
        : [];
      const guardianIds = [...new Set(riders.flatMap((r) => r.guardianIds))];
      const schoolIds = params.schoolIds ?? [...new Set(riders.map((r) => r.schoolId))];
      const primaryTargets = [...new Set([...params.holderActorIds, ...params.expectedReceiverActorIds])];
      const allRecipients = [...new Set([...primaryTargets, ...guardianIds])];
      const subs = state.pushSubscriptions ?? [];

      const alerts = (state.alerts ??= []);
      const alertId = `alert-${String(alerts.length + 1).padStart(4, '0')}`;
      const origin = (this.stagingConfig.publicOrigin ?? 'https://staging.proofpath.local').replace(/\/$/, '');

      const deliveries: AlertDeliveryRecord[] = [];
      const ackTokens: AlertAckTokenRecord[] = [];
      let seq = 0;

      // On-duty alarms stay `pending` (active in app) until explicitly acknowledged or case resolved
      for (const actorId of primaryTargets) {
        deliveries.push({
          id: `${alertId}-d${++seq}`,
          channel: 'duty_alarm',
          recipientActorId: actorId,
          urgency: 'high',
          status: 'pending',
          mode: 'live',
          sentAt: nowIso,
          note: 'Active on-duty alarm awaiting acknowledgement',
        });
      }

      for (const actorId of allRecipients) {
        // 1. Web Push to actor's registered subscription(s)
        const actorSubs = subs.filter((s) => s.actorId === actorId);
        if (actorSubs.length === 0) {
          deliveries.push({
            id: `${alertId}-d${++seq}`,
            channel: 'web_push',
            recipientActorId: actorId,
            urgency: 'high',
            ttlSeconds: CRITICAL_PUSH_TTL_S,
            status: 'skipped',
            mode: 'mock',
            sentAt: nowIso,
            error: 'no_push_subscription',
          });
        } else {
          for (const sub of actorSubs) {
            const deliveryId = `${alertId}-d${++seq}`;
            deliveries.push({
              id: deliveryId,
              channel: 'web_push',
              recipientActorId: actorId,
              destination: sub.endpoint,
              urgency: 'high',
              ttlSeconds: CRITICAL_PUSH_TTL_S,
              status: 'pending',
              mode: 'live',
              sentAt: nowIso,
            });
            pushJobs.push({ deliveryId, sub: structuredClone(sub) });
          }
        }

        // 2. Per-recipient single-use SMS ack token (ONLY hash persisted; raw link sent ONLY over SMS)
        const rawToken = randomBytes(16).toString('hex');
        ackTokens.push({
          recipientActorId: actorId,
          tokenHash: hashAckToken(rawToken),
          expiresAtMs: ackExpiresAtMs,
          used: false,
        });

        const actorRec = state.actors.find((a) => a.id === actorId);
        const destinationPhone = actorRec?.phone ?? this.stagingConfig.smsTestRecipient ?? null;

        if (!destinationPhone) {
          deliveries.push({
            id: `${alertId}-d${++seq}`,
            channel: 'sms',
            recipientActorId: actorId,
            urgency: 'high',
            status: 'skipped',
            mode: 'mock',
            sentAt: nowIso,
            error: 'no_phone_number',
          });
        } else {
          const deliveryId = `${alertId}-d${++seq}`;
          const ackUrl = `${origin}/ack?alertId=${encodeURIComponent(alertId)}&token=${encodeURIComponent(rawToken)}`;
          deliveries.push({
            id: deliveryId,
            channel: 'sms',
            recipientActorId: actorId,
            destination: `***${destinationPhone.slice(-4)}`,
            urgency: 'high',
            status: 'pending',
            mode: this.stagingConfig.smsProvider === 'textlk' && this.stagingConfig.smsApiKey ? 'live' : 'mock',
            sentAt: nowIso,
            note: 'Critical Tier 2 SMS queued',
          });
          smsJobs.push({
            deliveryId,
            phone: destinationPhone,
            message: `ProofPath ALERT (${params.kind}): ${params.summary} Confirm: ${ackUrl}`,
          });
        }
      }

      // Resolve next contact phone from param, guardian record, or staging fallback
      const guardianNextContact = state.actors.find(
        (a) => guardianIds.includes(a.id) && a.nextContactPhone,
      )?.nextContactPhone;
      const resolvedNextContact = params.nextContactPhone ?? guardianNextContact;

      const created: CustodyAlert = {
        id: alertId,
        tripId: params.tripId,
        schoolIds,
        riderIds: riders.map((r) => r.id),
        tier: 2,
        kind: params.kind,
        ...(params.event !== undefined ? { event: params.event } : {}),
        status: 'open',
        dutyAlarm: true,
        summary: params.summary,
        ...(params.caseId !== undefined ? { caseId: params.caseId } : {}),
        targetActorIds: allRecipients,
        ackEligibleActorIds: allRecipients,
        holderActorIds: [...new Set(params.holderActorIds)],
        expectedReceiverActorIds: [...new Set(params.expectedReceiverActorIds)],
        guardianActorIds: guardianIds,
        ackTokens,
        ackUsed: false,
        escalationDueAtMs,
        escalationCancelled: false,
        ...(resolvedNextContact !== undefined ? { nextContactPhone: resolvedNextContact } : {}),
        deliveries,
        createdAt: nowIso,
      };
      alerts.push(created);
      return sanitizeAlertForRead(created);
    });

    for (const job of pushJobs) {
      this.trackDelivery(alert.id, job.deliveryId, () =>
        this.pushDispatcher(
          job.sub,
          { alertId: alert.id, tier: 2, kind: params.kind, summary: params.summary },
          { ttlSeconds: CRITICAL_PUSH_TTL_S, urgency: 'high' },
        ),
      );
    }

    for (const job of smsJobs) {
      this.trackDelivery(alert.id, job.deliveryId, () => this.smsDispatcher(job.phone, job.message));
    }

    return alert;
  }

  /**
   * Consumes an acknowledgement once and cancels the Tier 3 escalation timer.
   * - `sms_link`: authenticates strictly via the per-recipient secret `ackToken` (hashed & compared against `alert.ackTokens`).
   * - `in_app`: authenticates via `actor` and checks membership in `alert.ackEligibleActorIds` (or `reviewer`).
   */
  acknowledgeAlert(input: {
    alertId: string;
    ackToken?: string | undefined;
    channel: 'in_app' | 'sms_link';
    actor?: Actor | undefined;
  }):
    | {
        ok: true;
        alertId: string;
        acknowledgedAt: string;
        acknowledgedBy: string;
        channel: 'in_app' | 'sms_link';
        escalationCancelled: true;
      }
    | StoreErrorResult {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();

    return this.store.transact((state) => {
      const alert = (state.alerts ?? []).find((a) => a.id === input.alertId);
      if (!alert) {
        return {
          ok: false,
          statusCode: 404,
          error: 'alert_not_found',
          message: `Alert not found: ${input.alertId}`,
        };
      }
      if (alert.tier < 2) {
        return {
          ok: false,
          statusCode: 400,
          error: 'ack_not_required',
          message: 'Routine alerts do not require acknowledgement',
        };
      }

      let acknowledgedBy: string;

      if (input.channel === 'sms_link') {
        if (!input.ackToken) {
          return {
            ok: false,
            statusCode: 400,
            error: 'malformed_request',
            message: 'ackToken is required for sms_link acknowledgement',
          };
        }
        const tokenHash = hashAckToken(input.ackToken);
        const tokenRec = (alert.ackTokens ?? []).find((t) => t.tokenHash === tokenHash);
        if (!tokenRec) {
          return {
            ok: false,
            statusCode: 403,
            error: 'invalid_ack_token',
            message: 'Acknowledgement token does not match this alert',
          };
        }
        if (tokenRec.used || alert.ackUsed || alert.status === 'acknowledged') {
          return {
            ok: false,
            statusCode: 410,
            error: 'ack_token_already_used',
            message: 'Acknowledgement token has already been consumed',
          };
        }
        if (now > tokenRec.expiresAtMs) {
          return {
            ok: false,
            statusCode: 410,
            error: 'ack_token_expired',
            message: 'Acknowledgement link has expired',
          };
        }
        acknowledgedBy = tokenRec.recipientActorId;
      } else {
        if (!input.actor) {
          return {
            ok: false,
            statusCode: 401,
            error: 'unauthorized',
            message: 'Authenticated actor required for in_app acknowledgement',
          };
        }
        const eligible = alert.ackEligibleActorIds ?? alert.targetActorIds;
        if (input.actor.role !== 'reviewer' && !eligible.includes(input.actor.id)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'forbidden',
            message: 'Actor is not an eligible recipient of this alert',
          };
        }
        if (alert.ackUsed || alert.status === 'acknowledged') {
          return {
            ok: false,
            statusCode: 410,
            error: 'ack_token_already_used',
            message: 'Alert has already been acknowledged',
          };
        }
        acknowledgedBy = input.actor.id;
      }

      for (const tok of alert.ackTokens ?? []) {
        tok.used = true;
      }
      for (const d of alert.deliveries) {
        if (d.channel === 'duty_alarm' && d.status === 'pending') {
          d.status = 'acknowledged';
          d.updatedAt = nowIso;
        }
      }

      alert.ackUsed = true;
      alert.status = 'acknowledged';
      alert.dutyAlarm = false;
      alert.acknowledgedAt = nowIso;
      alert.acknowledgedBy = acknowledgedBy;
      alert.acknowledgedChannel = input.channel;
      alert.escalationCancelled = true;

      return {
        ok: true,
        alertId: alert.id,
        acknowledgedAt: nowIso,
        acknowledgedBy,
        channel: input.channel,
        escalationCancelled: true,
      };
    });
  }

  private resolveActiveDriverForRider(
    snap: ReturnType<TripStore['readState']>,
    trip: ReturnType<TripStore['readState']>['trips'][number],
    rider: ReturnType<TripStore['readState']>['trips'][number]['riders'][number],
  ): string {
    const riderTransfer = [...(snap.stopEvents ?? [])]
      .reverse()
      .find(
        (s) =>
          s.tripId === trip.id &&
          s.event === 'driver_transfer' &&
          s.updatedRiders.some((u) => u.riderId === rider.id),
      );
    if (riderTransfer?.receivingActorId) return riderTransfer.receivingActorId;

    if (trip.substituteDriverIds && trip.substituteDriverIds.length > 0) {
      return trip.substituteDriverIds[trip.substituteDriverIds.length - 1]!;
    }

    const tripTransfer = [...(snap.stopEvents ?? [])]
      .reverse()
      .find((s) => s.tripId === trip.id && s.event === 'driver_transfer' && Boolean(s.receivingActorId));
    if (tripTransfer?.receivingActorId) return tripTransfer.receivingActorId;

    return trip.driverId;
  }

  /**
   * Runs one server-side watchdog + Tier 3 escalation tick at `store.now()`.
   * Automatically invoked on a periodic server timer (and callable explicitly in tests/staging).
   */
  evaluateWatchdogsAndEscalations(): {
    missedWindowAlerts: CustodyAlert[];
    escalatedAlerts: CustodyAlert[];
  } {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();
    const missedWindowAlerts: CustodyAlert[] = [];

    // 1. Check overdue watchdog windows
    const snap = this.store.readState();
    const dueWindows = (snap.watchdogWindows ?? []).filter((w) => !w.triggered && now >= w.deadlineAtMs);

    for (const wd of dueWindows) {
      const trip = snap.trips.find((t) => t.id === wd.tripId);
      if (!trip || trip.status !== 'open') continue;

      const scopedRiders = trip.riders.filter((r) => {
        if (wd.schoolId && r.schoolId !== wd.schoolId) return false;
        if (!r.expectedStages.includes(wd.phase)) return false;
        const stageOrder: Phase[] = ['H1', 'H2', 'H3', 'H4'];
        const targetIdx = stageOrder.indexOf(wd.phase);
        const lastIdx =
          r.lastEventKind && stageOrder.includes(r.lastEventKind as Phase)
            ? stageOrder.indexOf(r.lastEventKind as Phase)
            : -1;
        return lastIdx < targetIdx;
      });

      this.store.transact((state) => {
        const storedWd = (state.watchdogWindows ?? []).find((x) => x.id === wd.id);
        if (storedWd) storedWd.triggered = true;
      });

      if (scopedRiders.length === 0) continue;

      const holderActorIds: string[] = [];
      const expectedReceiverActorIds: string[] = [];

      for (const r of scopedRiders) {
        if (r.lastHolderActorId) {
          holderActorIds.push(r.lastHolderActorId);
        } else if (r.currentHolder === 'guardian') {
          holderActorIds.push(...r.guardianIds);
        } else if (r.currentHolder === 'driver') {
          holderActorIds.push(this.resolveActiveDriverForRider(snap, trip, r));
        } else if (r.currentHolder === 'school') {
          const gateActor = snap.actors.find((a) => a.role === 'gate_staff' && a.schoolId === r.schoolId);
          if (gateActor) holderActorIds.push(gateActor.id);
        }

        if (wd.phase === 'H1' || wd.phase === 'H3') {
          expectedReceiverActorIds.push(this.resolveActiveDriverForRider(snap, trip, r));
        } else if (wd.phase === 'H2') {
          const gateActor = snap.actors.find((a) => a.role === 'gate_staff' && a.schoolId === r.schoolId);
          if (gateActor) expectedReceiverActorIds.push(gateActor.id);
        } else if (wd.phase === 'H4') {
          if (r.authorizedCollector) {
            expectedReceiverActorIds.push(r.authorizedCollector.collectorActorId);
          } else {
            expectedReceiverActorIds.push(...r.guardianIds);
          }
        }
      }

      const alert = this.raiseCriticalAlert({
        tripId: trip.id,
        kind: 'missed_window',
        event: wd.phase,
        riderIds: scopedRiders.map((r) => r.id),
        schoolIds: [...new Set(scopedRiders.map((r) => r.schoolId))],
        holderActorIds,
        expectedReceiverActorIds,
        summary: `Missed ${wd.phase} handover window on ${trip.vanLabel} for ${scopedRiders.length} rider(s): ${scopedRiders.map((r) => r.id).join(', ')}`,
        ...(wd.nextContactPhone !== undefined ? { nextContactPhone: wd.nextContactPhone } : {}),
      });
      missedWindowAlerts.push(alert);
    }

    // 2. Escalate unacknowledged Tier 2 alerts past timeout -> Tier 3 (next-contact SMS + simulated call x2)
    const escalationSmsJobs: { alertId: string; deliveryId: string; phone: string; message: string }[] = [];

    const escalatedAlerts = this.store.transact((state) => {
      const escalated: CustodyAlert[] = [];
      for (const alert of state.alerts ?? []) {
        if (
          alert.tier === 2 &&
          alert.status === 'open' &&
          !alert.escalationCancelled &&
          alert.escalationDueAtMs !== undefined &&
          now >= alert.escalationDueAtMs
        ) {
          const nextContact = alert.nextContactPhone ?? this.stagingConfig.smsTestRecipient ?? null;
          alert.tier = 3;
          alert.status = 'escalated';
          alert.escalatedAt = nowIso;

          let seq = alert.deliveries.length;
          if (!nextContact) {
            alert.deliveries.push({
              id: `${alert.id}-d${++seq}`,
              channel: 'sms',
              recipientActorId: 'next-contact:unconfigured',
              urgency: 'high',
              status: 'skipped',
              mode: 'mock',
              sentAt: nowIso,
              error: 'no_next_contact_phone',
            });
          } else {
            const deliveryId = `${alert.id}-d${++seq}`;
            alert.deliveries.push({
              id: deliveryId,
              channel: 'sms',
              recipientActorId: `next-contact:***${nextContact.slice(-4)}`,
              destination: `***${nextContact.slice(-4)}`,
              urgency: 'high',
              status: 'pending',
              mode: this.stagingConfig.smsProvider === 'textlk' && this.stagingConfig.smsApiKey ? 'live' : 'mock',
              sentAt: nowIso,
              note: 'Tier 3 escalation SMS queued for next contact',
            });
            escalationSmsJobs.push({
              alertId: alert.id,
              deliveryId,
              phone: nextContact,
              message: `ProofPath ESCALATION (Tier 3): Unacknowledged alert — ${alert.summary}`,
            });
          }

          const callRecipient = nextContact ? `next-contact:***${nextContact.slice(-4)}` : 'next-contact:unconfigured';
          alert.deliveries.push(
            {
              id: `${alert.id}-d${++seq}`,
              channel: 'simulated_call',
              recipientActorId: callRecipient,
              urgency: 'high',
              status: 'simulated',
              mode: 'mock',
              sentAt: nowIso,
              note: 'Tier 3 automated call attempt 1 (simulated per hackathon scope)',
            },
            {
              id: `${alert.id}-d${++seq}`,
              channel: 'simulated_call',
              recipientActorId: callRecipient,
              urgency: 'high',
              status: 'simulated',
              mode: 'mock',
              sentAt: nowIso,
              note: 'Tier 3 automated call attempt 2 — DND repeat (simulated per hackathon scope)',
            },
          );

          escalated.push(sanitizeAlertForRead(alert));
        }
      }
      return escalated;
    });

    for (const job of escalationSmsJobs) {
      this.trackDelivery(job.alertId, job.deliveryId, () => this.smsDispatcher(job.phone, job.message));
    }

    return { missedWindowAlerts, escalatedAlerts };
  }

  /** Lists alerts scoped strictly to the authenticated actor's role. Never exposes ack tokens or raw ack URLs. */
  listAlertsForActor(
    actor: Actor,
    filter: { tripId?: string | undefined; tier?: 1 | 2 | 3 | undefined; status?: string | undefined } = {},
  ): CustodyAlert[] {
    const snap = this.store.readState();
    const filtered = (snap.alerts ?? []).filter((a) => {
      if (filter.tripId !== undefined && a.tripId !== filter.tripId) return false;
      if (filter.tier !== undefined && a.tier !== filter.tier) return false;
      if (filter.status !== undefined && a.status !== filter.status) return false;

      if (actor.role === 'reviewer') return true;
      if (a.targetActorIds.includes(actor.id)) return true;

      const trip = snap.trips.find((t) => t.id === a.tripId);
      if (!trip) return false;
      if (actor.role === 'driver') {
        if (a.kind === 'missed_window') return false;
        return this.store.isTripDriver(trip, actor.id);
      }
      if (actor.role === 'gate_staff') return actor.schoolId !== undefined && a.schoolIds.includes(actor.schoolId);
      if (actor.role === 'guardian') return a.guardianActorIds.includes(actor.id);
      return false;
    });

    return filtered.map(sanitizeAlertForRead);
  }
}
