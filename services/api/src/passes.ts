import { randomBytes } from 'node:crypto';
import {
  fromHex,
  HASH_LEN,
  KEY_LEN,
  type Holder,
  type Phase,
  type StopEvidence,
} from '@proofpath/protocol';
import {
  keyFingerprint,
  verifyInviteClaim,
  verifyPassApproval,
  type InviteClaimPayload,
  type PassApprovalPayload,
} from './signed-actions.js';
import type {
  Actor,
  CollectorInvite,
  CollectorPassRecord,
  PassLocation,
  PassLifecycleStatus,
  PreparedSpendJob,
  Rider,
  StoreErrorResult,
  TripStore,
} from './store.js';

// Clean pluggable boundary for Janitha's 27 Nov Midnight pass proof worker:
// - LocalPassProofAdapter handles fixture/unit/staging tests right now (labelled `local_adapter`).
// - When Janitha merges his Midnight Confirmation Worker + Proof Preparation + Ready Pass service,
//   swap in the live Midnight adapter here without touching any route or redemption logic.

export interface PassSpendSubmissionResult {
  queued: true;
  mode: 'live' | 'local_adapter';
  txHash?: string | undefined;
}

export interface PassProofAdapter {
  readonly mode: 'live' | 'local_adapter';
  notifyPlanApproved?(pass: CollectorPassRecord): Promise<void> | void;
  submitPreparedSpend(job: PreparedSpendJob): Promise<PassSpendSubmissionResult>;
}

export class LocalPassProofAdapter implements PassProofAdapter {
  readonly mode = 'local_adapter' as const;
  private readonly submittedJobs = new Map<string, PassSpendSubmissionResult>();

  async submitPreparedSpend(job: PreparedSpendJob): Promise<PassSpendSubmissionResult> {
    const existing = this.submittedJobs.get(job.idempotencyKey);
    if (existing) return existing;
    const result: PassSpendSubmissionResult = {
      queued: true,
      mode: 'local_adapter',
    };
    this.submittedJobs.set(job.idempotencyKey, result);
    return result;
  }
}

export interface CreateInviteInput {
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  collectorName: string;
  collectorActorId?: string | undefined;
  expiresInMs?: number | undefined;
}

export interface ClaimInviteInput {
  inviteToken: string;
  collectorActorId?: string | undefined;
  collectorKeyHex: string;
  passCommitmentHex: string;
  claimedAt: number;
  signatureHex: string;
}

export interface ApprovePassInput {
  passId: string;
  expectedVersion: number;
  guardianKeyHex: string;
  approvedAt: number;
  guardianSignatureHex: string;
}

export interface MarkPassReadyInput {
  passId: string;
  tagHex: string;
  proofHash: string;
  preparedSpendPayload?: string | undefined;
}

export interface RedeemPassInput {
  passId: string;
  tagHex: string;
  evidence: StopEvidence;
}

const DEFAULT_INVITE_TTL_MS = 4 * 60 * 60_000; // 4 hours

function isValidHexOfLen(hex: string, bytes: number): boolean {
  if (typeof hex !== 'string' || !new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(hex)) return false;
  try {
    return fromHex(hex, bytes).length === bytes;
  } catch {
    return false;
  }
}

export class PassService {
  private readonly store: TripStore;
  private readonly adapter: PassProofAdapter;

  constructor(store: TripStore, adapter?: PassProofAdapter) {
    this.store = store;
    this.adapter = adapter ?? new LocalPassProofAdapter();
  }

  /** Guardian creates a single-use collector invite (delivered via URL fragment `#invite=<token>`). */
  createInvite(
    caller: Actor,
    input: CreateInviteInput,
  ): { ok: true; invite: CollectorInvite; inviteFragment: string } | StoreErrorResult {
    if (caller.role !== 'guardian') {
      return {
        ok: false,
        statusCode: 403,
        error: 'guardian_role_required',
        message: 'Only a guardian may create a collector invite',
      };
    }
    if (!Array.isArray(input.riderIds) || input.riderIds.length === 0) {
      return { ok: false, statusCode: 400, error: 'malformed_request', message: 'riderIds must be non-empty' };
    }
    if (input.location === 'school_gate' && !input.stopId.startsWith('gate:')) {
      return { ok: false, statusCode: 400, error: 'invalid_stop_id', message: 'school_gate requires gate:<schoolId>' };
    }
    if (input.location === 'home_stop' && !input.stopId.startsWith('home:')) {
      return { ok: false, statusCode: 400, error: 'invalid_stop_id', message: 'home_stop requires home:<familyId>' };
    }

    const now = this.store.now();
    const nowIso = new Date(now).toISOString();
    const expiresAtMs = now + (input.expiresInMs ?? DEFAULT_INVITE_TTL_MS);

    return this.store.transact((state) => {
      const trip = state.trips.find((t) => t.id === input.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${input.tripId}` };
      }

      for (const rId of input.riderIds) {
        const rider = trip.riders.find((r) => r.id === rId);
        if (!rider) {
          return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
        }
        if (!rider.guardianIds.includes(caller.id)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'unauthorized_plan_edit',
            message: `Guardian ${caller.id} is not authorised for rider ${rider.id}`,
          };
        }
        if (input.location === 'school_gate' && input.stopId !== `gate:${rider.schoolId}`) {
          return {
            ok: false,
            statusCode: 400,
            error: 'wrong_pickup_location',
            message: `Gate pickup stopId for ${rider.id} must be gate:${rider.schoolId}`,
          };
        }
      }

      const token = randomBytes(16).toString('hex');
      const invites = (state.collectorInvites ??= []);
      const invite: CollectorInvite = {
        token,
        tripId: trip.id,
        riderIds: [...input.riderIds],
        location: input.location,
        stopId: input.stopId,
        collectorName: input.collectorName.trim() || 'Authorised Collector',
        collectorActorId: input.collectorActorId ?? 'collector-1',
        createdByGuardianId: caller.id,
        createdAt: nowIso,
        expiresAtMs,
        status: 'open',
      };
      invites.push(invite);

      return {
        ok: true,
        invite: structuredClone(invite),
        inviteFragment: `#invite=${token}`,
      };
    });
  }

  /**
   * Collector redeems the single-use invite once, binding their device-only Ed25519 key
   * and Midnight pass commitment (`passCommitmentHex`), awaiting guardian fingerprint approval.
   */
  claimInvite(
    input: ClaimInviteInput,
  ): { ok: true; pass: CollectorPassRecord; fingerprint: string } | StoreErrorResult {
    if (!isValidHexOfLen(input.collectorKeyHex, KEY_LEN)) {
      return { ok: false, statusCode: 400, error: 'invalid_public_key', message: 'Expected 32-byte hex collectorKeyHex' };
    }
    if (!isValidHexOfLen(input.passCommitmentHex, HASH_LEN)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_pass_commitment',
        message: 'Expected 32-byte hex passCommitmentHex',
      };
    }

    const now = this.store.now();
    const nowIso = new Date(now).toISOString();

    return this.store.transact((state) => {
      const invite = (state.collectorInvites ?? []).find((i) => i.token === input.inviteToken);
      if (!invite) {
        return { ok: false, statusCode: 404, error: 'invite_not_found', message: 'Collector invite not found' };
      }
      if (invite.status === 'claimed') {
        return { ok: false, statusCode: 410, error: 'invite_already_used', message: 'Collector invite was already redeemed' };
      }
      if (now > invite.expiresAtMs || invite.status === 'expired') {
        invite.status = 'expired';
        return { ok: false, statusCode: 410, error: 'invite_expired', message: 'Collector invite has expired' };
      }

      const collectorActorId = input.collectorActorId ?? invite.collectorActorId;
      if (collectorActorId !== invite.collectorActorId) {
        return {
          ok: false,
          statusCode: 403,
          error: 'collector_mismatch',
          message: `Invite is intended for ${invite.collectorActorId}, not ${collectorActorId}`,
        };
      }

      const claimPayload: InviteClaimPayload = {
        inviteToken: invite.token,
        tripId: invite.tripId,
        collectorActorId,
        collectorKeyHex: input.collectorKeyHex,
        passCommitmentHex: input.passCommitmentHex,
        claimedAt: input.claimedAt,
      };
      if (!verifyInviteClaim(claimPayload, input.signatureHex)) {
        return {
          ok: false,
          statusCode: 401,
          error: 'invalid_signature',
          message: 'Collector proof-of-possession signature verification failed',
        };
      }

      const fingerprint = keyFingerprint(input.collectorKeyHex);
      const passes = (state.collectorPasses ??= []);
      const passId = `pass-${String(passes.length + 1).padStart(4, '0')}`;

      const pass: CollectorPassRecord = {
        passId,
        inviteToken: invite.token,
        tripId: invite.tripId,
        riderIds: [...invite.riderIds],
        location: invite.location,
        stopId: invite.stopId,
        planVersion: 0, // assigned when guardian approves and increments plan version
        collectorActorId,
        collectorName: invite.collectorName,
        collectorKeyHex: input.collectorKeyHex,
        collectorKeyFingerprint: fingerprint,
        passCommitmentHex: input.passCommitmentHex,
        guardianActorId: invite.createdByGuardianId,
        status: 'awaiting_guardian_approval',
        createdAt: nowIso,
      };
      passes.push(pass);

      invite.status = 'claimed';
      invite.claimedAt = nowIso;
      invite.claimedPassId = passId;

      return {
        ok: true,
        pass: structuredClone(pass),
        fingerprint,
      };
    });
  }

  /**
   * Guardian verifies the collector's identity & key fingerprint and signs approval.
   * Atomically increments `planVersion`, holds H3 (gate pickup) or keeps H3 + replaces H4 (home stop),
   * binds the collector's device key, and transitions pass to `pending` (awaiting Midnight confirmation).
   */
  approvePass(
    caller: Actor,
    input: ApprovePassInput,
  ): { ok: true; pass: CollectorPassRecord; updatedRiders: Rider[] } | StoreErrorResult {
    if (caller.role !== 'guardian') {
      return { ok: false, statusCode: 403, error: 'guardian_role_required', message: 'Only the guardian may approve a collector pass' };
    }
    if (!this.store.isActiveActorKey(caller.id, 'guardian', input.guardianKeyHex)) {
      return { ok: false, statusCode: 403, error: 'guardian_key_not_active', message: 'Guardian signing key is not active' };
    }

    const nowIso = new Date(this.store.now()).toISOString();

    const result = this.store.transact<
      { ok: true; pass: CollectorPassRecord; updatedRiders: Rider[] } | StoreErrorResult
    >((state) => {
      const pass = (state.collectorPasses ?? []).find((p) => p.passId === input.passId);
      if (!pass) {
        return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${input.passId}` };
      }
      if (pass.guardianActorId !== caller.id) {
        return { ok: false, statusCode: 403, error: 'forbidden', message: 'Only the inviting guardian may approve this pass' };
      }
      if (pass.status !== 'awaiting_guardian_approval') {
        return {
          ok: false,
          statusCode: 409,
          error: 'pass_already_approved',
          message: `Pass ${pass.passId} is already in status ${pass.status}`,
        };
      }

      const approvalPayload: PassApprovalPayload = {
        passId: pass.passId,
        tripId: pass.tripId,
        riderIds: pass.riderIds,
        location: pass.location,
        stopId: pass.stopId,
        expectedVersion: input.expectedVersion,
        collectorActorId: pass.collectorActorId,
        collectorKeyHex: pass.collectorKeyHex,
        passCommitmentHex: pass.passCommitmentHex,
        approvedByActorId: caller.id,
        approvedAt: input.approvedAt,
      };
      if (!verifyPassApproval(approvalPayload, input.guardianSignatureHex, input.guardianKeyHex)) {
        return {
          ok: false,
          statusCode: 401,
          error: 'invalid_signature',
          message: 'Guardian Ed25519 approval signature verification failed',
        };
      }

      const trip = state.trips.find((t) => t.id === pass.tripId);
      if (!trip) {
        return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${pass.tripId}` };
      }

      const riders: Rider[] = [];
      for (const rId of pass.riderIds) {
        const rider = trip.riders.find((r) => r.id === rId);
        if (!rider) {
          return { ok: false, statusCode: 404, error: 'rider_not_found', message: `Rider not found: ${rId}` };
        }
        if (rider.planVersion !== input.expectedVersion) {
          return {
            ok: false,
            statusCode: 409,
            error: 'version_conflict',
            message: `Expected plan v${input.expectedVersion} for ${rider.id}, found v${rider.planVersion}`,
          };
        }
        riders.push(rider);
      }

      const newVersion = input.expectedVersion + 1;
      for (const rider of riders) {
        rider.planVersion = newVersion;
        rider.planChangeKind = pass.location === 'school_gate' ? 'gate_pickup' : 'home_collector';
        rider.authorizedCollector = {
          collectorActorId: pass.collectorActorId,
          collectorKeyHex: pass.collectorKeyHex,
          stopId: pass.stopId,
          authorizedByActorId: caller.id,
          authorizedAt: nowIso,
        };
        if (pass.location === 'school_gate') {
          // Gate pickup holds H3 boarding
          rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H3' && s !== 'H4');
        } else {
          // Home-stop collector keeps H3 boarding and replaces H4 recipient
          const stages = new Set<Phase>(rider.expectedStages);
          stages.add('H3');
          stages.add('H4');
          rider.expectedStages = (['H1', 'H2', 'H3', 'H4'] as const).filter((s) => stages.has(s));
        }
      }

      // Enrol the collector's device-only signing key so commitStopHandover recognizes them
      const enrolled = (state.enrolledKeys ??= []);
      const existingKey = enrolled.find(
        (k) => k.actorId === pass.collectorActorId && k.publicKeyHex === pass.collectorKeyHex && k.status === 'active',
      );
      if (!existingKey) {
        const nextVer = enrolled.filter((k) => k.actorId === pass.collectorActorId).length + 1;
        enrolled.push({
          keyId: `key-${pass.collectorActorId}-pass-${nextVer}`,
          actorId: pass.collectorActorId,
          role: 'collector',
          publicKeyHex: pass.collectorKeyHex,
          deviceLabel: `${pass.collectorName} Collector Pass Phone`,
          status: 'active',
          enrolledAt: nowIso,
        });
      }
      const collectorActor = state.actors.find((a) => a.id === pass.collectorActorId);
      if (!collectorActor) {
        state.actors.push({
          id: pass.collectorActorId,
          role: 'collector',
          displayName: pass.collectorName,
          publicKeyHex: pass.collectorKeyHex,
        });
      }

      // Mark older passes for any of these riders stale
      const riderSet = new Set(pass.riderIds);
      for (const other of state.collectorPasses ?? []) {
        if (
          other.passId !== pass.passId &&
          other.tripId === pass.tripId &&
          (other.status === 'pending' || other.status === 'ready') &&
          other.riderIds.some((id) => riderSet.has(id))
        ) {
          other.status = 'stale';
        }
      }

      pass.planVersion = newVersion;
      pass.guardianKeyHex = input.guardianKeyHex;
      pass.guardianSignatureHex = input.guardianSignatureHex;
      pass.approvedAt = nowIso;
      pass.status = 'pending';

      return {
        ok: true,
        pass: structuredClone(pass),
        updatedRiders: structuredClone(riders),
      };
    });

    if (result.ok && this.adapter.notifyPlanApproved) {
      void this.adapter.notifyPlanApproved(result.pass);
    }

    return result;
  }

  /**
   * Called by the Midnight proof preparation worker (or fixture harness) once both commitments confirm
   * and ZK membership + unused-tag proof is verified.
   * Crucially leaves `tagHex` UNUSED until signed pickup occurs!
   */
  markPassReady(
    input: MarkPassReadyInput,
  ): { ok: true; pass: CollectorPassRecord; tagUnused: true } | StoreErrorResult {
    if (!isValidHexOfLen(input.tagHex, HASH_LEN)) {
      return { ok: false, statusCode: 400, error: 'invalid_tag', message: 'Expected 32-byte hex tagHex' };
    }
    if (!isValidHexOfLen(input.proofHash, HASH_LEN)) {
      return { ok: false, statusCode: 400, error: 'invalid_proof_hash', message: 'Expected 32-byte hex proofHash' };
    }

    const nowIso = new Date(this.store.now()).toISOString();

    return this.store.transact((state) => {
      const pass = (state.collectorPasses ?? []).find((p) => p.passId === input.passId);
      if (!pass) {
        return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${input.passId}` };
      }
      if (pass.status === 'used' || (state.usedPassTags ?? []).includes(input.tagHex)) {
        return { ok: false, statusCode: 409, error: 'pass_already_used', message: 'One-time tag has already been spent' };
      }
      if (pass.status === 'awaiting_guardian_approval') {
        return {
          ok: false,
          statusCode: 409,
          error: 'pass_not_approved',
          message: 'Pass has not been approved by the guardian yet',
        };
      }

      // Check live planVersion for every covered rider
      const trip = state.trips.find((t) => t.id === pass.tripId);
      const superseded = pass.riderIds.some((rId) => {
        const rider = trip?.riders.find((r) => r.id === rId);
        return !rider || rider.planVersion !== pass.planVersion;
      });
      if (superseded || pass.status === 'stale') {
        pass.status = 'stale';
        return { ok: false, statusCode: 409, error: 'pass_stale', message: 'Plan version has been superseded' };
      }

      pass.tagHex = input.tagHex;
      pass.proofHash = input.proofHash;
      pass.preparedSpendPayload = input.preparedSpendPayload ?? `prepared:${pass.passId}:${input.tagHex}`;
      pass.readyAt = nowIso;
      pass.status = 'ready';

      // Note: `usedPassTags` is intentionally NOT touched here — readiness leaves the tag unused.
      return { ok: true, pass: structuredClone(pass), tagUnused: true };
    });
  }

  private computeLivePassStatus(pass: CollectorPassRecord, tripRiders: Rider[], usedTags: readonly string[]): PassLifecycleStatus {
    if (pass.status === 'used' || (pass.tagHex && usedTags.includes(pass.tagHex))) return 'used';
    if (pass.status === 'awaiting_guardian_approval') return 'awaiting_guardian_approval';
    const superseded = pass.riderIds.some((rId) => {
      const rider = tripRiders.find((r) => r.id === rId);
      return !rider || rider.planVersion !== pass.planVersion;
    });
    if (superseded || pass.status === 'stale') return 'stale';
    return pass.status;
  }

  /** Role-scoped live pass status read (never spends the one-time tag). */
  getPassStatus(
    actor: Actor,
    passId: string,
  ): { ok: true; pass: CollectorPassRecord; tagUsed: boolean } | StoreErrorResult {
    const snap = this.store.readState();
    const pass = (snap.collectorPasses ?? []).find((p) => p.passId === passId);
    if (!pass) {
      return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${passId}` };
    }
    const trip = snap.trips.find((t) => t.id === pass.tripId);
    const allowed = this.canActorViewPass(actor, pass, trip?.driverId, trip?.riders ?? []);
    if (!allowed) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Actor is not scoped to view this pass' };
    }

    const usedTags = snap.usedPassTags ?? [];
    const liveStatus = this.computeLivePassStatus(pass, trip?.riders ?? [], usedTags);
    return {
      ok: true,
      pass: { ...pass, status: liveStatus },
      tagUsed: Boolean(pass.tagHex && usedTags.includes(pass.tagHex)),
    };
  }

  listPassesForTrip(actor: Actor, tripId: string): CollectorPassRecord[] {
    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) return [];
    const usedTags = snap.usedPassTags ?? [];
    return (snap.collectorPasses ?? [])
      .filter((p) => p.tripId === tripId && this.canActorViewPass(actor, p, trip.driverId, trip.riders))
      .map((p) => ({
        ...p,
        status: this.computeLivePassStatus(p, trip.riders, usedTags),
      }));
  }

  private canActorViewPass(
    actor: Actor,
    pass: CollectorPassRecord,
    tripDriverId: string | undefined,
    tripRiders: Rider[],
  ): boolean {
    if (actor.role === 'reviewer') return true;
    if (actor.role === 'guardian') return pass.guardianActorId === actor.id;
    if (actor.role === 'collector') return pass.collectorActorId === actor.id;
    if (actor.role === 'driver') return tripDriverId === actor.id;
    if (actor.role === 'gate_staff') {
      return Boolean(
        actor.schoolId &&
          pass.riderIds.some((rId) => tripRiders.find((r) => r.id === rId)?.schoolId === actor.schoolId),
      );
    }
    return false;
  }

  /**
   * Atomic collector pickup redemption:
   * Rechecks location, current holder, live plan version, cached proof, unused tag,
   * and fresh two-witness signatures (collector + releasing gate staff or driver).
   * In one commit marks pass used, transfers custody, and queues the prepared Midnight spend idempotently.
   */
  async redeemPass(
    caller: Actor,
    input: RedeemPassInput,
  ): Promise<
    | {
        ok: true;
        passId: string;
        status: 'used';
        tagHex: string;
        receiptHash: string;
        receipt: string;
        updatedRiders: { riderId: string; childRef: string; currentHolder: Holder; lastReceiptHash: string }[];
        midnightSpendQueued: true;
        spendMode: 'live' | 'local_adapter';
        spendJobId: string;
        idempotentReplay: boolean;
      }
    | StoreErrorResult
  > {
    if (caller.role !== 'gate_staff' && caller.role !== 'driver' && caller.role !== 'collector') {
      return {
        ok: false,
        statusCode: 403,
        error: 'forbidden',
        message: 'Only gate staff, driver or collector may submit pickup pass redemption',
      };
    }

    const snap = this.store.readState();
    const pass = (snap.collectorPasses ?? []).find((p) => p.passId === input.passId);
    if (!pass) {
      return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${input.passId}` };
    }
    const trip = snap.trips.find((t) => t.id === pass.tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${pass.tripId}` };
    }

    const { offer } = input.evidence;

    // 1. Idempotent retry check: exact same redeemed handover evidence returns the same receipt
    if (pass.status === 'used' && pass.redeemedReceipt && pass.redeemedNonce === offer.nonce) {
      const existingStop = (snap.stopEvents ?? []).find((s) => s.receipt === pass.redeemedReceipt);
      const existingJob = (snap.preparedSpends ?? []).find((j) => j.passId === pass.passId);
      if (existingStop && existingJob) {
        const spendRes = await this.adapter.submitPreparedSpend(existingJob);
        return {
          ok: true,
          passId: pass.passId,
          status: 'used',
          tagHex: pass.tagHex!,
          receiptHash: existingStop.receipt,
          receipt: existingStop.receipt,
          updatedRiders: existingStop.updatedRiders,
          midnightSpendQueued: true,
          spendMode: spendRes.mode,
          spendJobId: existingJob.jobId,
          idempotentReplay: true,
        };
      }
    }

    // 2. Recheck pass readiness, stale version & unused one-time tag
    const usedTags = snap.usedPassTags ?? [];
    const liveStatus = this.computeLivePassStatus(pass, trip.riders, usedTags);

    if (liveStatus === 'used' || usedTags.includes(input.tagHex)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_already_used',
        message: 'One-time collector credential tag has already been used',
      };
    }
    if (liveStatus === 'stale') {
      this.store.transact((s) => {
        const target = (s.collectorPasses ?? []).find((p) => p.passId === pass.passId);
        if (target && target.status !== 'used') target.status = 'stale';
      });
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_stale',
        message: 'Collector pass is stale because the pickup plan version has changed',
      };
    }
    if (liveStatus !== 'ready' || !pass.tagHex || !pass.proofHash || !pass.preparedSpendPayload) {
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_not_ready',
        message: `Collector pass is ${liveStatus}; proof readiness is required before pickup`,
      };
    }
    if (input.tagHex !== pass.tagHex) {
      return {
        ok: false,
        statusCode: 400,
        error: 'tag_mismatch',
        message: 'Submitted one-time tag does not match the prepared pass proof',
      };
    }

    // 3. Recheck bound location, event kind, collector key, child set & current holder
    const expectedEvent = pass.location === 'school_gate' ? 'gate_pickup' : 'H4';
    const expectedHolder: Holder = pass.location === 'school_gate' ? 'school' : 'driver';

    if (offer.tripId !== pass.tripId) {
      return { ok: false, statusCode: 400, error: 'trip_mismatch', message: 'Evidence tripId does not match pass' };
    }
    if (offer.event !== expectedEvent || offer.stopId !== pass.stopId) {
      return {
        ok: false,
        statusCode: 400,
        error: 'wrong_pickup_location',
        message: `Pass is bound to ${pass.location} (${pass.stopId}, ${expectedEvent}), not ${offer.stopId} (${offer.event})`,
      };
    }
    if (offer.planVersion !== pass.planVersion) {
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_stale',
        message: `Pass is bound to plan v${pass.planVersion}, not v${offer.planVersion}`,
      };
    }
    if (offer.receiverRole !== 'collector' || offer.receiverKey !== pass.collectorKeyHex) {
      return {
        ok: false,
        statusCode: 403,
        error: 'collector_key_mismatch',
        message: 'Pickup offer must be signed by the exact collector device key bound to this pass',
      };
    }

    const passRiderRefs = new Set(
      pass.riderIds.map((rId) => trip.riders.find((r) => r.id === rId)?.saltedRef).filter(Boolean),
    );
    const offerRefs = offer.children.map((c) => c.childRef);
    if (offerRefs.length !== passRiderRefs.size || offerRefs.some((ref) => !passRiderRefs.has(ref))) {
      return {
        ok: false,
        statusCode: 400,
        error: 'child_set_mismatch',
        message: 'Handover children do not match the exact child set bound to this pass',
      };
    }

    for (const rId of pass.riderIds) {
      const rider = trip.riders.find((r) => r.id === rId);
      if (!rider || rider.currentHolder !== expectedHolder) {
        return {
          ok: false,
          statusCode: 409,
          error: 'holder_mismatch',
          message: `Rider ${rId} must currently be held by ${expectedHolder} for ${pass.location} pickup (currently ${rider?.currentHolder ?? 'unknown'})`,
        };
      }
    }

    // 4. Commit two-witness custody handover (verifies Ed25519 signatures, registry credentials, 30s live expiry, parent receipts)
    const commitRes = this.store.commitStopHandover(input.evidence);
    if (!commitRes.ok) {
      return commitRes;
    }

    // 5. Mark pass used, spend one-time tag, and enqueue prepared spend atomically in store
    const nowIso = new Date(this.store.now()).toISOString();
    const job = this.store.transact((state) => {
      const storedPass = (state.collectorPasses ?? []).find((p) => p.passId === pass.passId)!;
      const tags = (state.usedPassTags ??= []);
      if (!tags.includes(pass.tagHex!)) {
        tags.push(pass.tagHex!);
      }
      storedPass.status = 'used';
      storedPass.usedAt = nowIso;
      storedPass.redeemedReceipt = commitRes.receipt;
      storedPass.redeemedNonce = offer.nonce;

      const spends = (state.preparedSpends ??= []);
      const idempotencyKey = `${pass.passId}:${pass.tagHex}`;
      let spendJob = spends.find((j) => j.idempotencyKey === idempotencyKey);
      if (!spendJob) {
        spendJob = {
          jobId: `spend-${String(spends.length + 1).padStart(4, '0')}`,
          idempotencyKey,
          passId: pass.passId,
          tripId: pass.tripId,
          planVersion: pass.planVersion,
          tagHex: pass.tagHex!,
          preparedSpendPayload: pass.preparedSpendPayload!,
          pickupReceiptHash: commitRes.receipt,
          status: 'queued',
          queuedAt: nowIso,
        };
        spends.push(spendJob);
      }
      return structuredClone(spendJob);
    });

    const spendRes = await this.adapter.submitPreparedSpend(job);
    if (spendRes.txHash) {
      this.store.transact((state) => {
        const storedJob = (state.preparedSpends ?? []).find((j) => j.jobId === job.jobId);
        if (storedJob) {
          storedJob.status = 'submitted';
          storedJob.txHash = spendRes.txHash;
        }
      });
    }

    return {
      ok: true,
      passId: pass.passId,
      status: 'used',
      tagHex: pass.tagHex,
      receiptHash: commitRes.receiptHash,
      receipt: commitRes.receipt,
      updatedRiders: commitRes.updatedRiders,
      midnightSpendQueued: true,
      spendMode: spendRes.mode,
      spendJobId: job.jobId,
      idempotentReplay: commitRes.idempotentReplay,
    };
  }
}
