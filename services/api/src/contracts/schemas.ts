import type { Holder, Phase, Role, SealOutcome } from '@proofpath/protocol';
import type { Actor, PublicTripMeta, Rider, School } from '../store.js';

export const CONTRACT_DOMAINS = [
  'keys',
  'registry',
  'handovers',
  'root-claims',
  'sync',
  'plans',
  'passes',
  'alerts',
  'cases',
  'route-close',
  'seals',
] as const;

export type ContractDomain = (typeof CONTRACT_DOMAINS)[number];

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export interface FailureFixture {
  name: string;
  status: number;
  body: ApiErrorBody;
}

export interface EndpointContract<TReq = unknown, TRes = unknown> {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  authRoles: readonly Role[];
  request: TReq;
  responseStatus: number;
  response: TRes;
  failures: readonly FailureFixture[];
}

export interface DomainContract {
  domain: ContractDomain;
  planDay: '25 Nov' | '26 Nov' | '27 Nov' | '28 Nov';
  description: string;
  endpoints: readonly EndpointContract[];
}

// 1. keys — Device signing key enrolment & replacement (26 Nov)
export interface EnrolKeyRequest {
  actorId: string;
  role: Role;
  publicKeyHex: string;
  deviceLabel: string;
  replacesKeyHex?: string | undefined;
  issuerSignatureHex?: string | undefined;
}
export interface EnrolKeyResponse {
  keyId: string;
  actorId: string;
  role: Role;
  publicKeyHex: string;
  status: 'active' | 'revoked';
  enrolledAt: string;
}

// 2. registry — School operator approvals, day credentials & revocations (26 Nov)
export interface RegistryEntry {
  keyId: string;
  actorId: string;
  role: Role;
  issuerId: string;
  operatorId?: string | undefined;
  schoolId?: string | undefined;
  publicKeyHex: string;
  status: 'active' | 'revoked' | 'expired';
  expiresAt?: string | undefined;
}
export interface RegistrySnapshotResponse {
  approvedOperators: { schoolId: string; operatorId: string; approvedAt: string }[];
  credentials: RegistryEntry[];
}

// 3. handovers — Live stop handover commit H1 / H4 & exceptions (26 Nov)
export interface HandoverOffer {
  tripId: string;
  phase: Phase;
  planVersion: number;
  childRefs: string[];
  giverKeyHex: string;
  receiverKeyHex: string;
  prevStateHash: string | null;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}
export interface SubmitHandoverRequest {
  offer: HandoverOffer;
  receiverSignatureHex: string;
  giverSignatureHex: string;
  capturedAt: string;
  attestation: 'two_device_qr' | 'sms_otp_fallback' | 'self_release';
}
export interface SubmitHandoverResponse {
  receiptHash: string;
  tripId: string;
  phase: Phase;
  committedAt: string;
  updatedRiders: { riderId: string; currentHolder: Holder; lastReceiptHash: string }[];
  idempotentReplay: boolean;
}

// 4. root-claims — Batched gate root claim intake H2 / H3 (26 Nov)
export interface SubmitGateClaimRequest {
  tripId: string;
  schoolId: string;
  phase: 'H2' | 'H3';
  batchId: string;
  planVersion: number;
  giverKeyHex: string;
  receiverKeyHex: string;
  giverRootHex: string;
  receiverRootHex: string;
  giverObservedRefs: string[];
  receiverObservedRefs: string[];
  parentReceiptByChildRef: Record<string, string>;
  giverSignatureHex: string;
  receiverSignatureHex: string;
  capturedAt: string;
}
export interface SubmitGateClaimResponse {
  claimId: string;
  matchedRiderIds: string[];
  pendingParentRiderIds: string[];
  mismatchCaseId: string | null;
}

// 5. sync — Offline outbox replay (28 Nov)
export interface SyncQueueRequest {
  deviceKeyHex: string;
  syncedAt: string;
  handovers: SubmitHandoverRequest[];
  gateClaims: SubmitGateClaimRequest[];
}
export interface SyncQueueResponse {
  accepted: { nonce: string; receiptHash: string }[];
  bufferedPendingParent: { nonce: string; missingParentHash: string }[];
  flaggedForReview: { nonce: string; reason: string }[];
  rejected: { nonce: string; error: string }[];
}

// 6. plans — Plan reads & signed versioned edits (26–27 Nov)
export interface UpdatePlanRequest {
  tripId: string;
  riderIds: string[];
  expectedVersion: number;
  changeKind: 'gate_pickup' | 'home_collector' | 'direct_dropoff' | 'self_release' | 'confirmed_absence';
  collectorActorId?: string | undefined;
  collectorKeyHex?: string | undefined;
  signedByActorId: string;
  signatureHex: string;
}
export interface PlanStateResponse {
  trip: PublicTripMeta;
  rider: Rider;
  schools: School[];
  actor: Actor;
}

// 7. passes — Collector invite, Midnight readiness & atomic redemption (27 Nov)
export interface RedeemPassRequest {
  tripId: string;
  riderIds: string[];
  planVersion: number;
  location: 'school_gate' | 'home_stop';
  tagHex: string;
  collectorKeyHex: string;
  collectorSignatureHex: string;
  releasingSignatureHex: string;
}
export interface RedeemPassResponse {
  passId: string;
  status: 'used';
  tagHex: string;
  midnightSpendQueued: boolean;
  receiptHash: string;
}

// 8. alerts — Push subscriptions, tiered alerts & single-use ack (27 Nov)
export interface AcknowledgeAlertRequest {
  alertId: string;
  ackToken: string;
  channel: 'in_app' | 'sms_link';
}
export interface AcknowledgeAlertResponse {
  alertId: string;
  acknowledgedAt: string;
  escalationCancelled: boolean;
}

// 9. cases — Mismatch / sweep cases & append-only reviewer resolution (26–27 Nov)
export interface ResolveCaseRequest {
  caseId: string;
  resolutionSummary: string;
  resolvedHolder: Holder;
  reviewerKeyHex: string;
  reviewerSignatureHex: string;
}
export interface ResolveCaseResponse {
  resolutionId: string;
  caseId: string;
  status: 'resolved';
  visibleToGuardian: true;
  recordedAt: string;
}

// 10. route-close — End-of-route sweep check (Invariant I3, 27 Nov)
export interface CloseRouteRequest {
  tripId: string;
  driverKeyHex: string;
  driverSignatureHex: string;
}
export interface CloseRouteResponse {
  tripId: string;
  closed: boolean;
  blockedRiderIds: string[];
  sweepAlarmTriggered: boolean;
}

// 11. seals — Daily Cardano seal outcomes & family inclusion paths (28 Nov)
export interface TripSealResponse {
  tripId: string;
  vanId: string;
  outcome: SealOutcome;
  cardanoTxHash: string | null;
  midnightReceipts: string[];
  familyInclusionPath: {
    childRef: string;
    leafHash: string;
    merkleRoot: string;
    siblings: string[];
  }[];
}

// Live testnet deployments the API's chain-facing domains (passes, seals) point at.
export interface MidnightCollectorDeployment {
  network: 'preprod';
  /** The collector contract's address (hex), as the Midnight indexer and wallets name it. */
  contractAddress: string;
  /** Hash of the deploy transaction; explorers look transactions up by hash. */
  deployTxHash: string;
  deployBlockHeight: number;
  deployedAt: string;
  circuits: readonly ('publishPlan' | 'collect')[];
}

/** The Aiken credential registry on Cardano Preprod (contracts/deploy/preprod-plan.json and preprod-run.json). */
export interface CardanoRegistryDeployment {
  network: 'preprod';
  /** The `registry_address` validator's script address, where every credential and approval token is locked. */
  address: string;
  scriptHash: string;
  /** Each issuer's applied `credential` policy id: a key is valid only under its own issuer's policy. */
  issuers: readonly { issuerId: string; kind: 'operator' | 'school'; policyId: string }[];
  deployedAt: string;
}

/** One van day sealed by the relayer in a single transaction (contracts/deploy/preprod-seal-run.json). */
export interface CardanoSealedDay {
  txHash: string;
  /** Unix ms, as in the seal datum. */
  dayStart: number;
  cutoff: number;
  manifestDigest: string;
  sealedAt: string;
  trips: readonly {
    tripId: string;
    tripRef: string;
    /** Seal token unit: policy id followed by the trip reference. */
    unit: string;
    outcome: 'Complete' | 'Discrepancy' | 'Incomplete';
    receiptsRoot: string;
  }[];
}

/** The trip-seal validator applied to the registry and the coordinator key. */
export interface CardanoTripSealDeployment {
  network: 'preprod';
  policyId: string;
  /** Seals are locked here for good: the address has no spending path. */
  address: string;
  /** BLAKE2b-224 of the coordinator key that signs the day manifest and the seal transaction. */
  coordinatorKeyHash: string;
  /** TEST DATA ONLY: a rehearsal day signed by the public fixture keys, one trip per outcome. */
  rehearsal: CardanoSealedDay;
}

export interface ChainDeployments {
  midnight: { collector: MidnightCollectorDeployment };
  cardano: { registry: CardanoRegistryDeployment; tripSeal: CardanoTripSealDeployment };
}
