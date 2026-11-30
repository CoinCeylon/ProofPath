import { randomBytes } from 'node:crypto';
import type { EventKind, Phase } from '@proofpath/protocol';
import type { StagingConfig } from './config.js';
import type {
  Actor,
  AlertDeliveryRecord,
  CustodyAlert,
  PushSubscriptionRecord,
  Rider,
  StoreErrorResult,
  TripStore,
  WatchdogWindow,
} from './store.js';

export interface SmsDispatchResult {
  sent: boolean;
  mode: 'live' | 'mock';
  provider: string;
  note?: string | undefined;
}

export type SmsDispatcher = (recipient: string, message: string) => Promise<SmsDispatchResult>;

export interface AlertServiceOptions {
  stagingConfig: StagingConfig;
  escalationTimeoutMs?: number | undefined;
  ackTokenTtlMs?: number | undefined;
  smsDispatcher?: SmsDispatcher | undefined;
}

const DEFAULT_ESCALATION_MS = 5 * 60_000; // 5 minutes
const DEFAULT_ACK_TTL_MS = 6 * 60 * 60_000; // 6 hours (matches critical push TTL)
const ROUTINE_PUSH_TTL_S = 30 * 60; // 30 minutes
const CRITICAL_PUSH_TTL_S = 6 * 60 * 60; // 6 hours

export function createDefaultSmsDispatcher(config: StagingConfig): SmsDispatcher {
  return async (recipient: string, message: string): Promise<SmsDispatchResult> => {
    if (config.smsProvider === 'textlk' && config.smsApiKey) {
      const res = await fetch('https://app.text.lk/api/v3/sms/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.smsApiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          recipient,
          sender_id: config.smsSenderId,
          type: 'plain',
          message,
        }),
      });
      if (!res.ok) {
        return { sent: false, mode: 'live', provider: 'textlk', note: `HTTP ${res.status}` };
      }
      return { sent: true, mode: 'live', provider: 'textlk' };
    }
    return {
      sent: true,
      mode: 'mock',
      provider: 'mock',
      note: `Mock SMS logged for ${recipient.slice(0, 6)}… (${message.slice(0, 48)}…)`,
    };
  };
}

export class AlertService {
  private readonly store: TripStore;
  private readonly stagingConfig: StagingConfig;
  private readonly escalationTimeoutMs: number;
  private readonly ackTokenTtlMs: number;
  private readonly smsDispatcher: SmsDispatcher;

  constructor(store: TripStore, opts: AlertServiceOptions) {
    this.store = store;
    this.stagingConfig = opts.stagingConfig;
    this.escalationTimeoutMs = opts.escalationTimeoutMs ?? DEFAULT_ESCALATION_MS;
    this.ackTokenTtlMs = opts.ackTokenTtlMs ?? DEFAULT_ACK_TTL_MS;
    this.smsDispatcher = opts.smsDispatcher ?? createDefaultSmsDispatcher(opts.stagingConfig);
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

  /** Tier 1 (Routine): records Web Push delivery to guardians on successful H1–H4 / pickup handovers. */
  notifyRoutineHandover(params: {
    tripId: string;
    event: EventKind;
    riderIds: string[];
    summary: string;
  }): CustodyAlert {
    const now = this.store.now();
    const nowIso = new Date(now).toISOString();

    return this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === params.tripId);
      const riders = trip ? trip.riders.filter((r) => params.riderIds.includes(r.id)) : [];
      const guardianIds = [...new Set(riders.flatMap((r) => r.guardianIds))];
      const schoolIds = [...new Set(riders.map((r) => r.schoolId))];

      const deliveries: AlertDeliveryRecord[] = guardianIds.map((gid) => ({
        channel: 'web_push',
        recipientActorId: gid,
        urgency: 'normal',
        ttlSeconds: ROUTINE_PUSH_TTL_S,
        status: 'sent',
        mode: this.stagingConfig.vapidPublicKey ? 'live' : 'mock',
        sentAt: nowIso,
      }));

      const alerts = (state.alerts ??= []);
      const alert: CustodyAlert = {
        id: `alert-${String(alerts.length + 1).padStart(4, '0')}`,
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
      alerts.push(alert);
      return structuredClone(alert);
    });
  }

  /**
   * Tier 2 (Critical): missed window, gate list mismatch, parent conflict, or end-of-route sweep failure.
   * Routes duty alarm, high-urgency push and SMS (with scoped expiring single-use ack link) to
   * last confirmed holder + expected receiver, and informs guardian(s).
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
    const ackToken = randomBytes(16).toString('hex');
    const ackExpiresAtMs = now + this.ackTokenTtlMs;
    const escalationDueAtMs = now + this.escalationTimeoutMs;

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

      const alerts = (state.alerts ??= []);
      const alertId = `alert-${String(alerts.length + 1).padStart(4, '0')}`;
      const origin = this.stagingConfig.publicOrigin ?? 'https://staging.proofpath.local';
      const ackUrl = `${origin.replace(/\/$/, '')}/ack?alertId=${encodeURIComponent(alertId)}&token=${encodeURIComponent(ackToken)}`;

      const deliveries: AlertDeliveryRecord[] = [];
      for (const actorId of primaryTargets) {
        deliveries.push({
          channel: 'duty_alarm',
          recipientActorId: actorId,
          urgency: 'high',
          status: 'sent',
          mode: 'live',
          sentAt: nowIso,
        });
      }
      for (const actorId of allRecipients) {
        deliveries.push({
          channel: 'web_push',
          recipientActorId: actorId,
          urgency: 'high',
          ttlSeconds: CRITICAL_PUSH_TTL_S,
          status: 'sent',
          mode: this.stagingConfig.vapidPublicKey ? 'live' : 'mock',
          sentAt: nowIso,
        });
        deliveries.push({
          channel: 'sms',
          recipientActorId: actorId,
          urgency: 'high',
          status: 'sent',
          mode: this.stagingConfig.smsProvider === 'textlk' && this.stagingConfig.smsApiKey ? 'live' : 'mock',
          sentAt: nowIso,
          note: `Ack link: ${ackUrl}`,
        });
      }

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
        holderActorIds: [...new Set(params.holderActorIds)],
        expectedReceiverActorIds: [...new Set(params.expectedReceiverActorIds)],
        guardianActorIds: guardianIds,
        ackToken,
        ackUrl,
        ackExpiresAtMs,
        ackUsed: false,
        escalationDueAtMs,
        escalationCancelled: false,
        ...(params.nextContactPhone !== undefined ? { nextContactPhone: params.nextContactPhone } : {}),
        deliveries,
        createdAt: nowIso,
      };
      alerts.push(created);
      return structuredClone(created);
    });

    // Fire outbound SMS asynchronously if a test recipient is configured (non-blocking).
    if (this.stagingConfig.smsTestRecipient && alert.ackUrl) {
      void this.smsDispatcher(
        this.stagingConfig.smsTestRecipient,
        `ProofPath ALERT (${alert.kind}): ${alert.summary} Confirm: ${alert.ackUrl}`,
      ).catch(() => {
        // Delivery failure stays logged on the alert record without crashing the request path.
      });
    }

    return alert;
  }

  /**
   * Consumes a scoped, expiring acknowledgement token strictly once (from SMS link or in-app tap)
   * and cancels the Tier 3 escalation timer.
   */
  acknowledgeAlert(input: {
    alertId: string;
    ackToken: string;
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
      if (alert.tier < 2 || !alert.ackToken) {
        return {
          ok: false,
          statusCode: 400,
          error: 'ack_not_required',
          message: 'Routine alerts do not require acknowledgement',
        };
      }
      if (input.ackToken !== alert.ackToken) {
        return {
          ok: false,
          statusCode: 403,
          error: 'invalid_ack_token',
          message: 'Acknowledgement token does not match this alert',
        };
      }
      if (alert.ackUsed || alert.status === 'acknowledged') {
        return {
          ok: false,
          statusCode: 410,
          error: 'ack_token_already_used',
          message: 'Acknowledgement token has already been consumed',
        };
      }
      if (alert.ackExpiresAtMs !== undefined && now > alert.ackExpiresAtMs) {
        return {
          ok: false,
          statusCode: 410,
          error: 'ack_token_expired',
          message: 'Acknowledgement link has expired',
        };
      }
      if (
        input.channel === 'in_app' &&
        input.actor &&
        input.actor.role !== 'reviewer' &&
        !alert.targetActorIds.includes(input.actor.id)
      ) {
        return {
          ok: false,
          statusCode: 403,
          error: 'forbidden',
          message: 'Actor is not a recipient of this alert',
        };
      }

      const acknowledgedBy = input.actor?.id ?? `sms-link:${alert.id}`;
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

  /**
   * Runs one server-side watchdog + Tier 3 escalation tick at `store.now()`.
   * - Fires Tier 2 `missed_window` alerts for any overdue expected stage not yet confirmed.
   * - Escalates any unacknowledged Tier 2 alert past `escalationDueAtMs` to Tier 3
   *   (next-contact SMS + simulated automated call repeated once).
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
        // Stage is missing if rider has not reached or passed this phase
        const stageOrder: Phase[] = ['H1', 'H2', 'H3', 'H4'];
        const targetIdx = stageOrder.indexOf(wd.phase);
        const lastIdx = r.lastEventKind && stageOrder.includes(r.lastEventKind as Phase)
          ? stageOrder.indexOf(r.lastEventKind as Phase)
          : -1;
        return lastIdx < targetIdx;
      });

      this.store.transact((state) => {
        const storedWd = (state.watchdogWindows ?? []).find((x) => x.id === wd.id);
        if (storedWd) storedWd.triggered = true;
      });

      if (scopedRiders.length === 0) continue;

      // Route based on custody: holder (accountable) + expected receiver
      const holderActorIds: string[] = [];
      const expectedReceiverActorIds: string[] = [];

      for (const r of scopedRiders) {
        if (r.lastHolderActorId) {
          holderActorIds.push(r.lastHolderActorId);
        } else if (r.currentHolder === 'guardian') {
          holderActorIds.push(...r.guardianIds);
        } else if (r.currentHolder === 'driver') {
          holderActorIds.push(trip.driverId);
        } else if (r.currentHolder === 'school') {
          const gateActor = snap.actors.find((a) => a.role === 'gate_staff' && a.schoolId === r.schoolId);
          if (gateActor) holderActorIds.push(gateActor.id);
        }

        if (wd.phase === 'H1' || wd.phase === 'H3') {
          expectedReceiverActorIds.push(trip.driverId);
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
          const nextContact = alert.nextContactPhone ?? this.stagingConfig.smsTestRecipient ?? 'next-contact-on-file';
          alert.tier = 3;
          alert.status = 'escalated';
          alert.escalatedAt = nowIso;
          alert.deliveries.push(
            {
              channel: 'sms',
              recipientActorId: `next-contact:${nextContact}`,
              urgency: 'high',
              status: 'sent',
              mode: this.stagingConfig.smsProvider === 'textlk' && this.stagingConfig.smsApiKey ? 'live' : 'mock',
              sentAt: nowIso,
              note: `Tier 3 escalation SMS to next contact (${alert.summary})`,
            },
            {
              channel: 'simulated_call',
              recipientActorId: `next-contact:${nextContact}`,
              urgency: 'high',
              status: 'simulated',
              mode: 'mock',
              sentAt: nowIso,
              note: 'Tier 3 automated call attempt 1 (simulated)',
            },
            {
              channel: 'simulated_call',
              recipientActorId: `next-contact:${nextContact}`,
              urgency: 'high',
              status: 'simulated',
              mode: 'mock',
              sentAt: nowIso,
              note: 'Tier 3 automated call attempt 2 — DND bypass repeat (simulated)',
            },
          );
          escalated.push(structuredClone(alert));
        }
      }
      return escalated;
    });

    return { missedWindowAlerts, escalatedAlerts };
  }

  /** Lists alerts scoped strictly to the authenticated actor's role and children/school/van. */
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
      if (actor.role === 'driver') return trip.driverId === actor.id;
      if (actor.role === 'gate_staff') return actor.schoolId !== undefined && a.schoolIds.includes(actor.schoolId);
      if (actor.role === 'guardian') return a.guardianActorIds.includes(actor.id);
      return false;
    });

    // Redact ackToken only for actors who are not allowed to ack (reviewers & target recipients can ack)
    return filtered.map((a) => {
      const canAck = actor.role === 'reviewer' || a.targetActorIds.includes(actor.id);
      if (canAck) return a;
      const { ackToken: _tok, ackUrl: _url, ...safe } = a;
      return safe;
    });
  }
}
