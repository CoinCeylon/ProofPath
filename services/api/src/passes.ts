import { randomBytes } from 'node:crypto';
import {
  checkCollectorBinding,
  collectorBindingDigest,
  collectorFingerprint,
  fromHex,
  HASH_LEN,
  KEY_LEN,
  type CollectorBinding,
  type Holder,
  type Phase,
  type StopEvidence,
} from '@proofpath/protocol';
import type { PassProofError, PassProofPort } from './routes/pass-proof.js';
import {
  verifyInviteClaim,
  verifyPassApproval,
  type InviteClaimPayload,
  type PassApprovalPayload,
} from './signed-actions.js';
import type {
  Actor,
  CollectorInvite,
  CollectorPassRecord,
  PassLifecycleStatus,
  PassLocation,
  PreparedSpendJob,
  Rider,
  StoreErrorResult,
  StoreState,
  Trip,
  TripStore,
} from './store.js';

/** Matches the `PassView` returned by Janitha's `PassProofService.status(passId)`. */
export interface VerifiedPassProofView {
  passId: string;
  status: 'pending' | 'ready' | 'stale' | 'used';
  mode?: 'live' | 'local_adapter' | undefined;
  tripId?: string | undefined;
  planVersion?: number | undefined;
  stopId?: string | undefined;
  childRefs?: string[] | undefined;
  collectorKey?: string | undefined;
  tag?: string | null | undefined;
  proofDigest?: string | null | undefined;
  spendTxIds?: string[] | undefined;
}

/** Matches `PickupSpend` accepted by Janitha's `PassProofService.submitSpend(...)`. */
export interface PickupSpendRequest {
  tripId: string;
  planVersion: number;
  stopId: string;
  childRefs: string[];
  collectorKey: string;
  tag: string;
  pickupReceipt: string;
}

/**
 * Full proof-service port satisfied natively by Janitha's `PassProofService` (`contracts/compact/src/pass-service.ts`)
 * as well as test stand-ins implementing `PassProofPort`.
 */
export interface CoordinatorPassProofPort extends PassProofPort {
  registerPass?(input: {
    binding: CollectorBinding;
    collectorSignature: string;
    guardianKey: string;
    guardianSignature: string;
  }): { ok: true; pass: unknown } | PassProofError;
  submitSpend?(
    pickup: PickupSpendRequest,
  ): Promise<{ ok: true; pass: unknown; idempotencyKey: string } | PassProofError>;
}

export interface CreateInviteInput {
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  collectorName: string;
  expiresInMs?: number | undefined;
}

export interface ClaimInviteInput {
  inviteToken: string;
  collectorActorId?: string | undefined;
  collectorKeyHex: string;
  passCommitmentHex: string;
  claimedAt: number;
  signatureHex: string;
  /** Optional CollectorBinding signature from the collector phone (may also be supplied at approval time). */
  collectorBindingSignature?: string | undefined;
}

export interface ApprovePassInput {
  passId: string;
  expectedVersion: number;
  guardianKeyHex: string;
  approvedAt: number;
  /** Optional legacy PassApprovalPayload signature (verified if supplied). */
  guardianSignatureHex?: string | undefined;
  /** Required CollectorBinding signature from the collector's device key (may be provided on claim or approve). */
  collectorBindingSignature?: string | undefined;
  /** Required CollectorBinding approval signature from the guardian's active key. */
  guardianBindingSignature: string;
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

function asProofView(raw: unknown): VerifiedPassProofView | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<VerifiedPassProofView>;
  if (
    typeof v.passId !== 'string' ||
    (v.status !== 'pending' && v.status !== 'ready' && v.status !== 'stale' && v.status !== 'used')
  ) {
    return null;
  }
  return v as VerifiedPassProofView;
}

/**
 * Revokes ephemeral pass-bound collector keys when a pass is used, superseded, or made stale.
 * Clears `publicKeyHex` on the pass's collector actor so the revoked key can never sign again.
 */
export function revokePassKeys(state: StoreState, passIds: readonly string[], nowIso: string): void {
  if (passIds.length === 0) return;
  const passIdSet = new Set(passIds);
  const revokedPubs = new Set<string>();

  for (const key of state.enrolledKeys ?? []) {
    if (key.boundPassId && passIdSet.has(key.boundPassId) && key.status !== 'revoked') {
      key.status = 'revoked';
      key.disabledAt = nowIso;
      revokedPubs.add(key.publicKeyHex);
    }
  }

  for (const pass of state.collectorPasses ?? []) {
    if (passIdSet.has(pass.passId)) {
      revokedPubs.add(pass.collectorKeyHex);
    }
  }

  // Keep a pubkey active only if another still-active pass explicitly uses it
  const stillActivePubs = new Set<string>();
  for (const pass of state.collectorPasses ?? []) {
    if (!passIdSet.has(pass.passId) && (pass.status === 'pending' || pass.status === 'ready')) {
      stillActivePubs.add(pass.collectorKeyHex);
    }
  }

  for (const key of state.enrolledKeys ?? []) {
    if (
      key.role === 'collector' &&
      revokedPubs.has(key.publicKeyHex) &&
      !stillActivePubs.has(key.publicKeyHex) &&
      key.status !== 'revoked'
    ) {
      key.status = 'revoked';
      key.disabledAt = nowIso;
    }
  }

  for (const actor of state.actors) {
    if (
      actor.role === 'collector' &&
      actor.publicKeyHex &&
      revokedPubs.has(actor.publicKeyHex) &&
      !stillActivePubs.has(actor.publicKeyHex)
    ) {
      delete actor.publicKeyHex;
    }
  }
}

export class PassService {
  private readonly store: TripStore;
  private readonly passProofs: CoordinatorPassProofPort | undefined;
  private readonly inFlightSpends = new Map<string, Promise<void>>();

  constructor(store: TripStore, passProofs?: CoordinatorPassProofPort) {
    this.store = store;
    this.passProofs = passProofs;
  }

  private async runSpendOnce(
    spendKey: string,
    jobId: string,
    req: Parameters<NonNullable<CoordinatorPassProofPort['submitSpend']>>[0],
  ): Promise<void> {
    if (!this.passProofs?.submitSpend) return;
    const existing = this.inFlightSpends.get(spendKey);
    if (existing) {
      await existing;
      return;
    }
    const promise = (async () => {
      try {
        const spendRes = await this.passProofs!.submitSpend!(req);
        this.store.transact((state) => {
          const storedJob = (state.preparedSpends ?? []).find((j) => j.jobId === jobId);
          if (!storedJob) return;
          if (spendRes.ok) {
            storedJob.status = 'submitted';
            const view = asProofView(spendRes.pass);
            const txId = view?.spendTxIds?.[view.spendTxIds.length - 1];
            if (txId) storedJob.txHash = txId;
          } else {
            storedJob.status = 'failed';
            storedJob.lastError = spendRes.message;
          }
        });
      } catch (err) {
        this.store.transact((state) => {
          const storedJob = (state.preparedSpends ?? []).find((j) => j.jobId === jobId);
          if (storedJob) {
            storedJob.status = 'failed';
            storedJob.lastError = err instanceof Error ? err.message : String(err);
          }
        });
      } finally {
        this.inFlightSpends.delete(spendKey);
      }
    })();
    this.inFlightSpends.set(spendKey, promise);
    await promise;
  }

  /**
   * Guardian creates a single-use collector invite (delivered via URL fragment `#invite=<token>`).
   * Each invite gets its own unique per-pass collector account ID so collectors never share an account.
   */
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

      const invites = (state.collectorInvites ??= []);
      const token = randomBytes(16).toString('hex');
      // Always mint a brand-new server-assigned collector identity guaranteed not to collide with any existing account
      let collectorActorId = `collector-${token.slice(0, 12)}`;
      while (
        state.actors.some((a) => a.id === collectorActorId) ||
        invites.some((i) => i.collectorActorId === collectorActorId)
      ) {
        collectorActorId = `collector-${randomBytes(6).toString('hex')}`;
      }
      const invite: CollectorInvite = {
        token,
        tripId: trip.id,
        riderIds: [...input.riderIds],
        location: input.location,
        stopId: input.stopId,
        collectorName: input.collectorName.trim() || 'Authorised Collector',
        collectorActorId,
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

      const priorKeyRecs = (state.enrolledKeys ?? []).filter((k) => k.publicKeyHex === input.collectorKeyHex);
      if (priorKeyRecs.length > 0 && priorKeyRecs.every((k) => k.status === 'revoked' || k.status === 'disabled')) {
        return {
          ok: false,
          statusCode: 403,
          error: 'device_key_disabled',
          message: 'Collector public key has already been revoked; generate a fresh ephemeral device key',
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

      // Use protocol's canonical fingerprint over collectorKey + passCommitment together
      const fingerprint = collectorFingerprint(input.collectorKeyHex, input.passCommitmentHex);
      const passes = (state.collectorPasses ??= []);
      const passId = `pass-${String(passes.length + 1).padStart(4, '0')}`;

      const pass: CollectorPassRecord = {
        passId,
        inviteToken: invite.token,
        tripId: invite.tripId,
        riderIds: [...invite.riderIds],
        location: invite.location,
        stopId: invite.stopId,
        planVersion: 0,
        collectorActorId,
        collectorName: invite.collectorName,
        collectorKeyHex: input.collectorKeyHex,
        collectorKeyFingerprint: fingerprint,
        passCommitmentHex: input.passCommitmentHex,
        guardianActorId: invite.createdByGuardianId,
        ...(input.collectorBindingSignature !== undefined
          ? { collectorBindingSignature: input.collectorBindingSignature }
          : {}),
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
   * Guardian verifies the collector's identity & key+commitment fingerprint and signs approval.
   * Atomically increments `planVersion`, holds H3 (gate pickup) or keeps H3 + replaces H4 (home stop),
   * revokes superseded pass keys, binds the new pass key (tagged with `boundPassId`), computes canonical
   * `proofPassId` (`collectorBindingDigest`), and registers with `PassProofService` when binding signatures are provided.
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
    if (!this.passProofs?.registerPass) {
      return {
        ok: false,
        statusCode: 503,
        error: 'proof_service_unavailable',
        message: 'Midnight pass proof service is not attached; collector pass cannot be approved or registered for proving',
      };
    }

    const nowIso = new Date(this.store.now()).toISOString();

    return this.store.transact<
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

      // Defense in depth: never overwrite any pre-existing account (e.g. driver, gate staff, guardian, or another collector)
      if (state.actors.some((a) => a.id === pass.collectorActorId)) {
        return {
          ok: false,
          statusCode: 409,
          error: 'collector_account_conflict',
          message: `Account ${pass.collectorActorId} already exists and cannot be overwritten by a collector pass`,
        };
      }

      if (input.guardianSignatureHex !== undefined) {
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
      }

      const collectorBindingSignature = input.collectorBindingSignature ?? pass.collectorBindingSignature;
      const guardianBindingSignature = input.guardianBindingSignature;
      if (!collectorBindingSignature || !guardianBindingSignature) {
        return {
          ok: false,
          statusCode: 400,
          error: 'missing_binding_signatures',
          message: 'Both collectorBindingSignature and guardianBindingSignature are required to register the pass with the proof service',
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
      const childRefs = riders.map((r) => r.saltedRef);
      if (!childRefs.every((ref) => isValidHexOfLen(ref, HASH_LEN))) {
        return {
          ok: false,
          statusCode: 400,
          error: 'malformed_binding',
          message: 'Every child on a collector pass must have a 32-byte hex saltedRef for Midnight proof registration',
        };
      }

      const binding: CollectorBinding = {
        tripId: pass.tripId,
        planVersion: newVersion,
        stopId: pass.stopId,
        childRefs,
        collectorKey: pass.collectorKeyHex,
        passCommitment: pass.passCommitmentHex,
      };

      const bindingErrors = checkCollectorBinding(
        binding,
        collectorBindingSignature,
        input.guardianKeyHex,
        guardianBindingSignature,
      );
      if (bindingErrors.length > 0) {
        return {
          ok: false,
          statusCode: bindingErrors.includes('malformed_binding') ? 400 : 401,
          error: bindingErrors[0]!,
          message: `CollectorBinding verification failed: ${bindingErrors.join(', ')}`,
        };
      }

      // Register with PassProofService BEFORE mutating store state so a pass can never be stuck pending outside the proof service
      const regRes = this.passProofs!.registerPass!({
        binding,
        collectorSignature: collectorBindingSignature,
        guardianKey: input.guardianKeyHex,
        guardianSignature: guardianBindingSignature,
      });
      if (!regRes.ok) {
        const code =
          regRes.statusCode === 400 ||
          regRes.statusCode === 401 ||
          regRes.statusCode === 403 ||
          regRes.statusCode === 404 ||
          regRes.statusCode === 409 ||
          regRes.statusCode === 503
            ? regRes.statusCode
            : 400;
        return {
          ok: false,
          statusCode: code,
          error: regRes.error,
          message: regRes.message,
        };
      }

      for (const rider of riders) {
        rider.planVersion = newVersion;
        rider.planChangeKind = pass.location === 'school_gate' ? 'gate_pickup' : 'home_collector';
        delete rider.selfReleasePermission;
        rider.authorizedCollector = {
          collectorActorId: pass.collectorActorId,
          collectorKeyHex: pass.collectorKeyHex,
          stopId: pass.stopId,
          authorizedByActorId: caller.id,
          authorizedAt: nowIso,
        };
        if (pass.location === 'school_gate') {
          rider.expectedStages = rider.expectedStages.filter((s) => s !== 'H3' && s !== 'H4');
        } else {
          const stages = new Set<Phase>(rider.expectedStages);
          stages.add('H3');
          stages.add('H4');
          rider.expectedStages = (['H1', 'H2', 'H3', 'H4'] as const).filter((s) => stages.has(s));
        }
      }

      // Mark older passes for these riders stale AND revoke their pass-bound keys
      const riderSet = new Set(pass.riderIds);
      const supersededPassIds: string[] = [];
      for (const other of state.collectorPasses ?? []) {
        if (
          other.passId !== pass.passId &&
          other.tripId === pass.tripId &&
          (other.status === 'pending' || other.status === 'ready') &&
          other.riderIds.some((id) => riderSet.has(id))
        ) {
          other.status = 'stale';
          supersededPassIds.push(other.passId);
        }
      }
      if (supersededPassIds.length > 0) {
        revokePassKeys(state, supersededPassIds, nowIso);
      }

      // Enrol this collector's brand-new pass-bound account and ephemeral key (never mutates existing accounts)
      const enrolled = (state.enrolledKeys ??= []);
      const nextVer = enrolled.filter((k) => k.actorId === pass.collectorActorId).length + 1;
      enrolled.push({
        keyId: `key-${pass.collectorActorId}-pass-${nextVer}`,
        actorId: pass.collectorActorId,
        role: 'collector',
        publicKeyHex: pass.collectorKeyHex,
        deviceLabel: `${pass.collectorName} Collector Pass Phone`,
        boundPassId: pass.passId,
        status: 'active',
        enrolledAt: nowIso,
      });

      state.actors.push({
        id: pass.collectorActorId,
        role: 'collector',
        displayName: pass.collectorName,
        publicKeyHex: pass.collectorKeyHex,
      });

      pass.proofPassId = collectorBindingDigest(binding);
      pass.planVersion = newVersion;
      pass.guardianKeyHex = input.guardianKeyHex;
      if (input.guardianSignatureHex !== undefined) {
        pass.guardianSignatureHex = input.guardianSignatureHex;
      }
      pass.collectorBindingSignature = collectorBindingSignature;
      pass.guardianBindingSignature = guardianBindingSignature;
      pass.approvedAt = nowIso;
      pass.status = 'pending';

      return {
        ok: true,
        pass: structuredClone(pass),
        updatedRiders: structuredClone(riders),
      };
    });
  }

  /** Queries the attached PassProofService for authoritative Midnight proof state (never trusts client claims). */
  private readProofView(pass: CollectorPassRecord): VerifiedPassProofView | null {
    if (!this.passProofs) return null;
    if (pass.proofPassId) {
      const byDigest = asProofView(this.passProofs.status(pass.proofPassId));
      if (byDigest) return byDigest;
    }
    return asProofView(this.passProofs.status(pass.passId));
  }

  private computeLivePassStatus(
    pass: CollectorPassRecord,
    tripRiders: Rider[],
    usedTags: readonly string[],
    proofView: VerifiedPassProofView | null,
  ): PassLifecycleStatus {
    if (pass.status === 'used' || (pass.tagHex && usedTags.includes(pass.tagHex)) || proofView?.status === 'used') {
      return 'used';
    }
    if (pass.status === 'awaiting_guardian_approval') return 'awaiting_guardian_approval';

    const superseded = pass.riderIds.some((rId) => {
      const rider = tripRiders.find((r) => r.id === rId);
      return !rider || rider.planVersion !== pass.planVersion;
    });
    if (superseded || pass.status === 'stale' || proofView?.status === 'stale') return 'stale';

    // A pass is ONLY `ready` when the Midnight proof service authoritatively reports `ready` with a tag & proofDigest
    if (
      proofView &&
      proofView.status === 'ready' &&
      typeof proofView.tag === 'string' &&
      isValidHexOfLen(proofView.tag, HASH_LEN) &&
      typeof proofView.proofDigest === 'string' &&
      isValidHexOfLen(proofView.proofDigest, HASH_LEN)
    ) {
      return 'ready';
    }

    return 'pending';
  }

  /** Role-scoped live pass status read (queries Midnight proof service; never spends the one-time tag). */
  getPassStatus(
    actor: Actor,
    passId: string,
  ): { ok: true; pass: CollectorPassRecord; tagUsed: boolean; proofServiceAttached: boolean } | StoreErrorResult {
    const snap = this.store.readState();
    const pass = (snap.collectorPasses ?? []).find((p) => p.passId === passId || p.proofPassId === passId);
    if (!pass) {
      return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${passId}` };
    }
    const trip = snap.trips.find((t) => t.id === pass.tripId);
    const allowed = this.canActorViewPass(actor, pass, trip);
    if (!allowed) {
      return { ok: false, statusCode: 403, error: 'forbidden', message: 'Actor is not scoped to view this pass' };
    }

    const usedTags = snap.usedPassTags ?? [];
    const proofView = this.readProofView(pass);
    const liveStatus = this.computeLivePassStatus(pass, trip?.riders ?? [], usedTags, proofView);
    const effectiveTag = proofView?.tag ?? pass.tagHex;
    const effectiveProof = proofView?.proofDigest ?? pass.proofHash;

    return {
      ok: true,
      pass: {
        ...pass,
        status: liveStatus,
        ...(effectiveTag ? { tagHex: effectiveTag } : {}),
        ...(effectiveProof ? { proofHash: effectiveProof } : {}),
      },
      tagUsed: Boolean((effectiveTag && usedTags.includes(effectiveTag)) || proofView?.status === 'used'),
      proofServiceAttached: Boolean(this.passProofs),
    };
  }

  listPassesForTrip(actor: Actor, tripId: string): CollectorPassRecord[] {
    const snap = this.store.readState();
    const trip = snap.trips.find((t) => t.id === tripId);
    if (!trip) return [];
    const usedTags = snap.usedPassTags ?? [];
    return (snap.collectorPasses ?? [])
      .filter((p) => p.tripId === tripId && this.canActorViewPass(actor, p, trip))
      .map((p) => {
        const proofView = this.readProofView(p);
        const liveStatus = this.computeLivePassStatus(p, trip.riders, usedTags, proofView);
        return {
          ...p,
          status: liveStatus,
          ...(proofView?.tag ? { tagHex: proofView.tag } : {}),
          ...(proofView?.proofDigest ? { proofHash: proofView.proofDigest } : {}),
        };
      });
  }

  private canActorViewPass(
    actor: Actor,
    pass: CollectorPassRecord,
    trip: Trip | undefined,
  ): boolean {
    if (actor.role === 'reviewer') return true;
    if (actor.role === 'guardian') return pass.guardianActorId === actor.id;
    if (actor.role === 'collector') return pass.collectorActorId === actor.id;
    if (actor.role === 'driver') return trip !== undefined && this.store.isTripDriver(trip, actor.id);
    if (actor.role === 'gate_staff') {
      const tripRiders = trip?.riders ?? [];
      return Boolean(
        actor.schoolId &&
          pass.riderIds.some((rId) => tripRiders.find((r) => r.id === rId)?.schoolId === actor.schoolId),
      );
    }
    return false;
  }

  /**
   * Atomic collector pickup redemption:
   * - Requires an attached Midnight PassProofPort (refuses `503` otherwise — never trusts unverified client proofs).
   * - Verifies authoritative Midnight readiness (`status === 'ready'`, matching `tag`, non-null `proofDigest`,
   *   and matching trip/version/stop/childRefs/collectorKey).
   * - Rechecks location, holder, live planVersion, unused tag, and fresh two-witness signatures.
   * - Atomically commits custody (with `allowCollectorCommit: true`), marks pass used, spends tag,
   *   revokes the ephemeral collector pass key, and submits the cached Midnight spend idempotently.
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

    if (!this.passProofs) {
      return {
        ok: false,
        statusCode: 503,
        error: 'proof_service_unavailable',
        message: 'Midnight pass proof service is not attached to this coordinator; pickup passes cannot be verified or redeemed',
      };
    }

    const snap = this.store.readState();
    const pass = (snap.collectorPasses ?? []).find((p) => p.passId === input.passId || p.proofPassId === input.passId);
    if (!pass) {
      return { ok: false, statusCode: 404, error: 'pass_not_found', message: `Pass not found: ${input.passId}` };
    }
    const trip = snap.trips.find((t) => t.id === pass.tripId);
    if (!trip) {
      return { ok: false, statusCode: 404, error: 'trip_not_found', message: `Trip not found: ${pass.tripId}` };
    }

    const { offer } = input.evidence;
    const passChildRefs = pass.riderIds
      .map((rId) => trip.riders.find((r) => r.id === rId)?.saltedRef)
      .filter((ref): ref is string => Boolean(ref))
      .sort();

    // 1. Idempotent retry check: exact same redeemed handover evidence returns the same receipt
    if (pass.status === 'used' && pass.redeemedReceipt && pass.redeemedNonce === offer.nonce) {
      const existingStop = (snap.stopEvents ?? []).find((s) => s.receipt === pass.redeemedReceipt);
      const existingJob = (snap.preparedSpends ?? []).find((j) => j.passId === pass.passId);
      if (existingStop && existingJob) {
        if (this.passProofs.submitSpend && existingJob.status !== 'submitted' && existingJob.status !== 'confirmed') {
          await this.runSpendOnce(existingJob.idempotencyKey, existingJob.jobId, {
            tripId: pass.tripId,
            planVersion: pass.planVersion,
            stopId: pass.stopId,
            childRefs: passChildRefs,
            collectorKey: pass.collectorKeyHex,
            tag: pass.tagHex!,
            pickupReceipt: existingStop.receipt,
          });
        }
        return {
          ok: true,
          passId: pass.passId,
          status: 'used',
          tagHex: pass.tagHex!,
          receiptHash: existingStop.receipt,
          receipt: existingStop.receipt,
          updatedRiders: existingStop.updatedRiders,
          midnightSpendQueued: true,
          spendMode: this.passProofs.mode,
          spendJobId: existingJob.jobId,
          idempotentReplay: true,
        };
      }
    }

    // 2. Query authoritative Midnight proof service & verify readiness, tag, proofDigest & binding match
    const usedTags = snap.usedPassTags ?? [];
    const proofView = this.readProofView(pass);
    const liveStatus = this.computeLivePassStatus(pass, trip.riders, usedTags, proofView);

    if (liveStatus === 'used' || usedTags.includes(input.tagHex)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_already_used',
        message: 'One-time collector credential tag has already been used',
      };
    }
    if (liveStatus === 'stale') {
      const nowIso = new Date(this.store.now()).toISOString();
      this.store.transact((s) => {
        const target = (s.collectorPasses ?? []).find((p) => p.passId === pass.passId);
        if (target && target.status !== 'used') target.status = 'stale';
        revokePassKeys(s, [pass.passId], nowIso);
      });
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_stale',
        message: 'Collector pass is stale because the pickup plan version has changed',
      };
    }
    if (liveStatus !== 'ready' || !proofView || !proofView.tag || !proofView.proofDigest) {
      return {
        ok: false,
        statusCode: 409,
        error: 'pass_not_ready',
        message: `Midnight proof is not ready for pass ${pass.passId} (status: ${liveStatus})`,
      };
    }

    // Cross-check proof service's verified binding metadata against our stored pass
    if (
      (proofView.tripId !== undefined && proofView.tripId !== pass.tripId) ||
      (proofView.planVersion !== undefined && proofView.planVersion !== pass.planVersion) ||
      (proofView.stopId !== undefined && proofView.stopId !== pass.stopId) ||
      (proofView.collectorKey !== undefined && proofView.collectorKey !== pass.collectorKeyHex) ||
      (proofView.childRefs !== undefined &&
        [...proofView.childRefs].sort().join(',') !== passChildRefs.join(','))
    ) {
      return {
        ok: false,
        statusCode: 409,
        error: 'proof_binding_mismatch',
        message: 'Midnight proof binding does not match this pass’s trip, plan version, stop, children or collector key',
      };
    }

    if (input.tagHex !== proofView.tag) {
      return {
        ok: false,
        statusCode: 400,
        error: 'tag_mismatch',
        message: 'Submitted one-time tag does not match the Midnight-verified proof tag',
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

    if (
      !Array.isArray(offer.children) ||
      offer.children.some((c) => !c || typeof c !== 'object' || typeof c.childRef !== 'string')
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'malformed_request',
        message: 'Handover offer children must be an array of child link objects with string childRef',
      };
    }

    const offerRefs = offer.children.map((c) => c.childRef).sort();
    if (offerRefs.join(',') !== passChildRefs.join(',')) {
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

    // 4. Commit two-witness custody handover (only redeemPass may pass allowCollectorCommit: true)
    const commitRes = this.store.commitStopHandover(input.evidence, { allowCollectorCommit: true });
    if (!commitRes.ok) {
      return commitRes;
    }

    // 5. Mark pass used, spend tag, revoke the ephemeral collector pass key, and enqueue Midnight spend atomically
    const nowIso = new Date(this.store.now()).toISOString();
    const job = this.store.transact((state) => {
      const storedPass = (state.collectorPasses ?? []).find((p) => p.passId === pass.passId)!;
      const tags = (state.usedPassTags ??= []);
      if (!tags.includes(proofView.tag!)) {
        tags.push(proofView.tag!);
      }
      storedPass.status = 'used';
      storedPass.tagHex = proofView.tag!;
      storedPass.proofHash = proofView.proofDigest!;
      storedPass.usedAt = nowIso;
      storedPass.redeemedReceipt = commitRes.receipt;
      storedPass.redeemedNonce = offer.nonce;

      // Revoke ephemeral pass key immediately upon redemption so it can never sign another handover
      revokePassKeys(state, [pass.passId], nowIso);

      const spends = (state.preparedSpends ??= []);
      const idempotencyKey = `${pass.proofPassId ?? pass.passId}:${proofView.tag}`;
      let spendJob = spends.find((j) => j.idempotencyKey === idempotencyKey);
      if (!spendJob) {
        spendJob = {
          jobId: `spend-${String(spends.length + 1).padStart(4, '0')}`,
          idempotencyKey,
          passId: pass.passId,
          ...(pass.proofPassId !== undefined ? { proofPassId: pass.proofPassId } : {}),
          tripId: pass.tripId,
          planVersion: pass.planVersion,
          tagHex: proofView.tag!,
          pickupReceiptHash: commitRes.receipt,
          status: 'queued',
          queuedAt: nowIso,
        };
        spends.push(spendJob);
      }
      return structuredClone(spendJob);
    });

    // 6. Submit cached Midnight spend via PassProofService (deduplicated across concurrent retries; never undoes custody)
    if (this.passProofs.submitSpend) {
      await this.runSpendOnce(job.idempotencyKey, job.jobId, {
        tripId: pass.tripId,
        planVersion: pass.planVersion,
        stopId: pass.stopId,
        childRefs: passChildRefs,
        collectorKey: pass.collectorKeyHex,
        tag: proofView.tag,
        pickupReceipt: commitRes.receipt,
      });
    }

    return {
      ok: true,
      passId: pass.passId,
      status: 'used',
      tagHex: proofView.tag,
      receiptHash: commitRes.receiptHash,
      receipt: commitRes.receipt,
      updatedRiders: commitRes.updatedRiders,
      midnightSpendQueued: true,
      spendMode: this.passProofs.mode,
      spendJobId: job.jobId,
      idempotentReplay: commitRes.idempotentReplay,
    };
  }
}
