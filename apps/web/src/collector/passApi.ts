import {
  COLLECTOR_DOMAINS,
  encodeCollectorBinding,
  NONCE_LEN,
  randomBytes,
  signWitnessUpload,
  toHex,
  utf8,
  type CollectorBinding,
  type Hex,
  type StopEvidence,
} from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import { actorHeaders } from '../device/enrolment.js';
import { request } from '../handover/coordinator.js';
import { CoordinatorError } from '../registryApi.js';

// One-time collector passes (27 Nov), as the app uses them:
//
//   POST /api/passes/invites                guardian: create a single-use invite
//   POST /api/passes/invites/:token/claim   collector's phone: claim it with its own key
//   POST /api/passes/:passId/approve        guardian: approve after comparing the fingerprint
//   POST /api/passes/:digest/witness        collector's phone: send the pass secret once, over HTTPS
//   GET  /api/passes/:digest/proof          anyone: pending, ready, stale or used
//   GET  /api/passes/:passId                a live pass check for the people at the pickup
//   GET  /api/trips/:tripId/passes          the passes this account may see on a trip
//   POST /api/passes/redeem                 the signed pickup, which spends the pass once
//
// The collector's key and pass secret are made on the collector's phone and
// never leave it, except the secret, once, to the proof service.

export type PassLocation = 'school_gate' | 'home_stop';
export type PassStatus = 'awaiting_guardian_approval' | 'pending' | 'ready' | 'stale' | 'used';

export interface CollectorPass {
  passId: string;
  /** The binding digest; the proof service's id for this pass. Set on approval. */
  proofPassId?: string;
  tripId: string;
  riderIds: string[];
  location: PassLocation;
  stopId: string;
  planVersion: number;
  collectorActorId: string;
  collectorName: string;
  collectorKeyHex: string;
  collectorKeyFingerprint: string;
  passCommitmentHex: string;
  guardianActorId: string;
  status: PassStatus;
  tagHex?: string;
  createdAt: string;
  approvedAt?: string;
  usedAt?: string;
}

/** Where a pass stands in the proof service (contracts/compact pass-service.ts). */
export type PassStage =
  | 'plan_queued'
  | 'plan_submitted'
  | 'awaiting_witness'
  | 'proving'
  | 'ready'
  | 'spend_queued'
  | 'spend_submitted'
  | 'used'
  | 'stale';

export interface ProofView {
  passId: string;
  status: 'pending' | 'ready' | 'stale' | 'used';
  /** pending covers plan_queued, plan_submitted, awaiting_witness and proving; only awaiting_witness takes the secret. */
  stage?: PassStage;
  mode?: 'live' | 'local_adapter';
  /** The proof service's fingerprint of the bound collector key and commitment. */
  fingerprint?: string;
  tag?: string | null;
}

export interface RedeemResult {
  passId: string;
  status: 'used';
  receiptHash: string;
  updatedRiders: { riderId: string; currentHolder: string; lastReceiptHash: string }[];
  spendMode: 'live' | 'local_adapter';
  idempotentReplay: boolean;
}

// ---------------------------------------------------------------- pass secret

/**
 * The pass commitment the Midnight contract uses: passCommitment(secret) in
 * collector.compact, which is SHA-256 over the 32-byte padded domain
 * "proofpath:pass:v1" followed by the 32-byte secret. (Checked against
 * @midnight-ntwrk/compact-runtime 0.21 persistentHash.)
 */
export async function passCommitment(secret: Uint8Array): Promise<Hex> {
  if (secret.length !== 32) throw new Error('A pass secret is 32 bytes');
  const input = new Uint8Array(64);
  input.set(utf8('proofpath:pass:v1'));
  input.set(secret, 32);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return toHex(new Uint8Array(digest));
}

// ---------------------------------------------------------------- invite link

/**
 * What the guardian's invite link carries to the collector's phone, in the
 * URL fragment (never sent to any server). Besides the single-use token, the
 * phone needs the binding details so it can sign the binding itself.
 */
export interface InviteLink {
  token: string;
  tripId: string;
  collectorActorId: string;
  collectorName: string;
  location: PassLocation;
  stopId: string;
  childRefs: Hex[];
  /** The plan version the pass will be approved at: the children's current version + 1. */
  planVersion: number;
}

const INVITE_PREFIX = '#invite=';

function toBase64Url(text: string): string {
  return btoa(String.fromCharCode(...utf8(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function inviteLinkUrl(link: InviteLink): string {
  return `${window.location.origin}/${INVITE_PREFIX}${toBase64Url(JSON.stringify(link))}`;
}

export function isInviteHash(hash: string): boolean {
  return hash.startsWith(INVITE_PREFIX);
}

/** Reads an invite link from a URL fragment, or throws if it is not a complete invite. */
export function readInviteHash(hash: string): InviteLink {
  const raw = JSON.parse(fromBase64Url(hash.slice(INVITE_PREFIX.length))) as Partial<InviteLink>;
  if (
    typeof raw.token !== 'string' ||
    typeof raw.tripId !== 'string' ||
    typeof raw.collectorActorId !== 'string' ||
    typeof raw.collectorName !== 'string' ||
    (raw.location !== 'school_gate' && raw.location !== 'home_stop') ||
    typeof raw.stopId !== 'string' ||
    !Array.isArray(raw.childRefs) ||
    typeof raw.planVersion !== 'number'
  ) {
    throw new Error('This invite link is incomplete. Ask the guardian to send it again.');
  }
  return raw as InviteLink;
}

// ---------------------------------------------------------------- binding

export function bindingFor(link: Pick<InviteLink, 'tripId' | 'planVersion' | 'stopId' | 'childRefs'>, collectorKey: Hex, commitment: Hex): CollectorBinding {
  return {
    tripId: link.tripId,
    planVersion: link.planVersion,
    stopId: link.stopId,
    childRefs: [...link.childRefs],
    collectorKey,
    passCommitment: commitment,
  };
}

/** The guardian's approval of a binding, signed with the guardian phone's device key. */
export function signBindingApproval(signer: DeviceSigner, binding: CollectorBinding): Hex {
  return toHex(signer.sign(COLLECTOR_DOMAINS.approval, encodeCollectorBinding(binding)));
}

// ---------------------------------------------------------------- guardian

export async function createInvite(
  actor: Actor,
  input: { tripId: string; riderIds: string[]; location: PassLocation; stopId: string; collectorName: string },
): Promise<{ token: string; collectorActorId: string; expiresAtMs: number }> {
  const { invite } = await request<{ invite: { token: string; collectorActorId: string; expiresAtMs: number } }>(
    '/api/passes/invites',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify(input),
    },
  );
  return invite;
}

export async function approvePass(
  actor: Actor,
  signer: DeviceSigner,
  pass: CollectorPass,
  currentVersion: number,
  childRefs: Hex[],
): Promise<CollectorPass> {
  const binding = bindingFor(
    { tripId: pass.tripId, planVersion: currentVersion + 1, stopId: pass.stopId, childRefs },
    pass.collectorKeyHex,
    pass.passCommitmentHex,
  );
  const res = await request<{ pass: CollectorPass }>(`/api/passes/${encodeURIComponent(pass.passId)}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({
      expectedVersion: currentVersion,
      guardianKeyHex: signer.publicKey,
      approvedAt: Date.now(),
      guardianBindingSignature: signBindingApproval(signer, binding),
    }),
  });
  return res.pass;
}

// ---------------------------------------------------------------- collector's phone

export async function claimInvite(
  link: InviteLink,
  body: { collectorKeyHex: Hex; passCommitmentHex: Hex; claimedAt: number; signatureHex: Hex; collectorBindingSignature: Hex },
): Promise<{ pass: CollectorPass; fingerprint: string }> {
  return request<{ pass: CollectorPass; fingerprint: string }>(
    `/api/passes/invites/${encodeURIComponent(link.token)}/claim`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collectorActorId: link.collectorActorId, ...body }),
    },
  );
}

/** Sends the pass secret once, signed with the collector's key. Only works over HTTPS (or on this computer). */
export async function uploadWitness(bindingDigest: Hex, secret: Uint8Array, collectorSecretKey: Uint8Array): Promise<ProofView> {
  const auth = signWitnessUpload(bindingDigest, secret, collectorSecretKey, Date.now(), toHex(randomBytes(NONCE_LEN)));
  const { pass } = await request<{ pass: ProofView }>(`/api/passes/${encodeURIComponent(bindingDigest)}/witness`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ auth, secret: toHex(secret) }),
  });
  return pass;
}

export async function fetchProofView(bindingDigest: Hex): Promise<ProofView> {
  const { pass } = await request<{ pass: ProofView }>(`/api/passes/${encodeURIComponent(bindingDigest)}/proof`, {
    headers: {},
  });
  return pass;
}

// ---------------------------------------------------------------- live checks and pickup

export async function listTripPasses(actor: Actor, tripId: string): Promise<CollectorPass[]> {
  const { passes } = await request<{ passes: CollectorPass[] }>(`/api/trips/${encodeURIComponent(tripId)}/passes`, {
    headers: actorHeaders(actor),
  });
  return passes;
}

/** The live pass check at the pickup: asks the coordinator (and through it, the proof service) right now. */
export async function checkPassLive(actor: Actor, passId: string): Promise<{ pass: CollectorPass; tagUsed: boolean }> {
  return request<{ pass: CollectorPass; tagUsed: boolean }>(`/api/passes/${encodeURIComponent(passId)}`, {
    headers: actorHeaders(actor),
  });
}

export function redeemPass(actor: Actor, passId: string, tagHex: string, evidence: StopEvidence): Promise<RedeemResult> {
  return request<RedeemResult>('/api/passes/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify({ passId, tagHex, evidence }),
  });
}

// ---------------------------------------------------------------- errors

export function explainPassError(e: unknown): string {
  if (!(e instanceof CoordinatorError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'invite_already_used':
      return 'This invite was already used. Ask the guardian for a new one.';
    case 'invite_expired':
      return 'This invite has expired. Ask the guardian for a new one.';
    case 'invite_not_found':
      return 'This invite does not exist. Check the link with the guardian.';
    case 'version_conflict':
      return "The children's plan changed since the invite was made. Ask the guardian for a new invite.";
    case 'collector_signature_invalid':
      return "The collector's signature on the pass did not match. The plan probably changed; ask for a new invite.";
    case 'guardian_key_not_active':
      return "This phone's key is not an active guardian key. Check Device Setup.";
    case 'proof_service_unavailable':
      return 'The pass proof service is not running on the coordinator.';
    case 'https_required':
      return 'The pass secret can only be sent over HTTPS.';
    case 'pass_pending':
      return 'The plan for this pass is not confirmed on chain yet.';
    case 'pass_stale':
      return "This pass is stale: the children's plan has changed since it was approved.";
    case 'pass_used':
    case 'pass_already_used':
      return 'This pass has already been used.';
    case 'pass_not_ready':
      return 'This pass is not ready yet. Do not hand over; wait or call the guardian.';
    case 'collector_key_mismatch':
      return 'The pickup offer was not signed by the phone bound to this pass. Do not hand over.';
    case 'child_set_mismatch':
      return 'The children in the offer are not exactly the children on the pass. Do not hand over.';
    case 'wrong_pickup_location':
      return 'This pass is for a different pickup place. Do not hand over.';
    case 'holder_mismatch':
      return 'The coordinator does not show these children with you right now. Refresh and check.';
    case 'offline':
      return 'Could not reach the coordinator. A live pass check is required, so do not hand over yet.';
    default:
      return e.message;
  }
}