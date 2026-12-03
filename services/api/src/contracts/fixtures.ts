import { DEFAULT_SEED } from '../seed.js';
import type {
  AcknowledgeAlertRequest,
  AcknowledgeAlertResponse,
  ChainDeployments,
  CloseRouteRequest,
  CloseRouteResponse,
  ContractDomain,
  DomainContract,
  EnrolKeyRequest,
  EnrolKeyResponse,
  PlanStateResponse,
  RedeemPassRequest,
  RedeemPassResponse,
  RegistrySnapshotResponse,
  ResolveCaseRequest,
  ResolveCaseResponse,
  SubmitGateClaimRequest,
  SubmitGateClaimResponse,
  SubmitHandoverRequest,
  SubmitHandoverResponse,
  SyncQueueRequest,
  SyncQueueResponse,
  TripSealResponse,
  UpdatePlanRequest,
} from './schemas.js';

const DEMO_TRIP = DEFAULT_SEED.trips[0]!;
const DEMO_GUARDIAN_1 = DEFAULT_SEED.actors.find((a) => a.id === 'guardian-1')!;
const DEMO_CHILD_1 = DEMO_TRIP.riders[0]!;
const DEMO_SCHOOL_A = DEFAULT_SEED.schools[0]!;

const TEST_PUB_GUARDIAN = 'a1'.repeat(32);
const TEST_PUB_DRIVER = 'b2'.repeat(32);
const TEST_PUB_GATE_A = 'c3'.repeat(32);
const TEST_PUB_COLLECTOR = 'd4'.repeat(32);
const TEST_PUB_REVIEWER = 'e5'.repeat(32);
const TEST_SIG = '11'.repeat(64);
const TEST_HASH_H1 = 'aa'.repeat(32);
const TEST_ROOT_A = 'bb'.repeat(32);

export const API_CONTRACTS: Readonly<Record<ContractDomain, DomainContract>> = {
  keys: {
    domain: 'keys',
    planDay: '26 Nov',
    description: 'Device signing key enrolment, replacement and deactivation.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/keys/enrol',
        summary: 'Register or replace an Ed25519 device signing key for an actor.',
        authRoles: ['guardian', 'driver', 'gate_staff', 'collector', 'reviewer'],
        request: {
          actorId: 'driver-1',
          role: 'driver',
          publicKeyHex: TEST_PUB_DRIVER,
          deviceLabel: 'Demo Android Phone',
        } satisfies EnrolKeyRequest,
        responseStatus: 201,
        response: {
          keyId: 'key-driver-1-v1',
          actorId: 'driver-1',
          role: 'driver',
          publicKeyHex: TEST_PUB_DRIVER,
          status: 'active',
          enrolledAt: '2026-11-26T06:30:00.000Z',
        } satisfies EnrolKeyResponse,
        failures: [
          {
            name: 'invalid_public_key',
            status: 400,
            body: { error: 'invalid_public_key', message: 'Expected 32-byte hex Ed25519 public key' },
          },
          {
            name: 'issuer_not_authorized',
            status: 403,
            body: { error: 'issuer_not_authorized', message: 'Only the role issuer may enrol or revoke this key' },
          },
        ],
      },
    ],
  },

  registry: {
    domain: 'registry',
    planDay: '26 Nov',
    description: 'School approvals of van operators, active driver/staff credentials and revocations.',
    endpoints: [
      {
        method: 'GET',
        path: '/api/registry',
        summary: 'Fetch approved van operators and active/revoked device credentials.',
        authRoles: ['driver', 'gate_staff', 'reviewer'],
        request: null,
        responseStatus: 200,
        response: {
          approvedOperators: [
            { schoolId: 'school-a', operatorId: 'operator-1', approvedAt: '2026-11-25T10:00:00.000Z' },
            { schoolId: 'school-b', operatorId: 'operator-1', approvedAt: '2026-11-25T10:05:00.000Z' },
          ],
          credentials: [
            {
              keyId: 'key-driver-1-v1',
              actorId: 'driver-1',
              role: 'driver',
              issuerId: 'operator-1',
              operatorId: 'operator-1',
              publicKeyHex: TEST_PUB_DRIVER,
              status: 'active',
            },
            {
              keyId: 'key-gate-a-v1',
              actorId: 'gate-a',
              role: 'gate_staff',
              issuerId: 'school-a',
              schoolId: 'school-a',
              publicKeyHex: TEST_PUB_GATE_A,
              status: 'active',
            },
          ],
        } satisfies RegistrySnapshotResponse,
        failures: [
          {
            name: 'unapproved_operator',
            status: 403,
            body: { error: 'unapproved_operator', message: 'Operator is not approved by any school on this trip' },
          },
        ],
      },
    ],
  },

  handovers: {
    domain: 'handovers',
    planDay: '26 Nov',
    description: 'Commit a two-witness signed stop handover (H1 morning boarding or H4 home pickup).',
    endpoints: [
      {
        method: 'POST',
        path: '/api/handovers',
        summary: 'Verify roles, Ed25519 signatures, plan version, nonce and 30s expiry, then commit custody.',
        authRoles: ['guardian', 'driver', 'collector'],
        request: {
          offer: {
            tripId: DEMO_TRIP.id,
            phase: 'H1',
            planVersion: 1,
            childRefs: ['ref-child-1-demo', 'ref-child-2-demo'],
            giverKeyHex: TEST_PUB_GUARDIAN,
            receiverKeyHex: TEST_PUB_DRIVER,
            prevStateHash: null,
            nonce: 'nonce-h1-0001',
            issuedAt: '2026-11-26T01:30:00.000Z',
            expiresAt: '2026-11-26T01:30:30.000Z',
          },
          receiverSignatureHex: TEST_SIG,
          giverSignatureHex: TEST_SIG,
          capturedAt: '2026-11-26T01:30:08.000Z',
          attestation: 'two_device_qr',
        } satisfies SubmitHandoverRequest,
        responseStatus: 200,
        response: {
          receiptHash: TEST_HASH_H1,
          tripId: DEMO_TRIP.id,
          phase: 'H1',
          committedAt: '2026-11-26T01:30:09.000Z',
          updatedRiders: [
            { riderId: 'child-1', currentHolder: 'driver', lastReceiptHash: TEST_HASH_H1 },
            { riderId: 'child-2', currentHolder: 'driver', lastReceiptHash: TEST_HASH_H1 },
          ],
          idempotentReplay: false,
        } satisfies SubmitHandoverResponse,
        failures: [
          {
            name: 'expired_offer',
            status: 400,
            body: { error: 'expired_offer', message: 'Handover QR offer exceeded the 30-second expiry window' },
          },
          {
            name: 'invalid_signature',
            status: 401,
            body: { error: 'invalid_signature', message: 'Giver or receiver Ed25519 signature verification failed' },
          },
          {
            name: 'stale_plan_version',
            status: 409,
            body: { error: 'stale_plan_version', message: 'Handover offer references an outdated plan version' },
          },
        ],
      },
    ],
  },

  'root-claims': {
    domain: 'root-claims',
    planDay: '26 Nov',
    description: 'Intake of independent driver and gate-staff signed Merkle roots for H2 and H3.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/gate-claims',
        summary: 'Verify both gate roots and giver parent map, move matched riders, and flag mismatches.',
        authRoles: ['driver', 'gate_staff'],
        request: {
          tripId: DEMO_TRIP.id,
          schoolId: 'school-a',
          phase: 'H2',
          batchId: 'batch-school-a-h2',
          planVersion: 1,
          giverKeyHex: TEST_PUB_DRIVER,
          receiverKeyHex: TEST_PUB_GATE_A,
          giverRootHex: TEST_ROOT_A,
          receiverRootHex: TEST_ROOT_A,
          giverObservedRefs: ['ref-child-1-demo', 'ref-child-2-demo'],
          receiverObservedRefs: ['ref-child-1-demo', 'ref-child-2-demo'],
          parentReceiptByChildRef: {
            'ref-child-1-demo': TEST_HASH_H1,
            'ref-child-2-demo': TEST_HASH_H1,
          },
          giverSignatureHex: TEST_SIG,
          receiverSignatureHex: TEST_SIG,
          capturedAt: '2026-11-26T02:05:00.000Z',
        } satisfies SubmitGateClaimRequest,
        responseStatus: 200,
        response: {
          claimId: 'claim-h2-school-a-1',
          matchedRiderIds: ['child-1', 'child-2'],
          pendingParentRiderIds: [],
          mismatchCaseId: null,
        } satisfies SubmitGateClaimResponse,
        failures: [
          {
            name: 'same_role_signers',
            status: 400,
            body: { error: 'same_role_signers', message: 'Gate batch requires distinct driver and gate_staff keys' },
          },
          {
            name: 'school_scope_mismatch',
            status: 403,
            body: { error: 'school_scope_mismatch', message: 'Gate staff key is not scoped to the submitted school' },
          },
        ],
      },
    ],
  },

  sync: {
    domain: 'sync',
    planDay: '28 Nov',
    description: 'Reconcile offline-queued handovers and gate claims with dependency replay.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/sync',
        summary: 'Upload queued offline evidence pairs, check capture-time windows and buffer missing parents.',
        authRoles: ['guardian', 'driver', 'gate_staff', 'collector'],
        request: {
          deviceKeyHex: TEST_PUB_DRIVER,
          syncedAt: '2026-11-26T02:10:00.000Z',
          handovers: [],
          gateClaims: [],
        } satisfies SyncQueueRequest,
        responseStatus: 200,
        response: {
          accepted: [{ nonce: 'nonce-h1-0001', receiptHash: TEST_HASH_H1 }],
          bufferedPendingParent: [],
          flaggedForReview: [],
          rejected: [],
        } satisfies SyncQueueResponse,
        failures: [
          {
            name: 'clock_skew_review',
            status: 422,
            body: { error: 'clock_skew_review', message: 'Captured timestamp falls outside the signed offer window' },
          },
        ],
      },
    ],
  },

  plans: {
    domain: 'plans',
    planDay: '27 Nov',
    description: 'Read child-specific expected stages and submit signed, versioned pickup plan changes.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/plans',
        summary: 'Verify role-authorised plan edit, increment plan version, and adjust expected stages.',
        authRoles: ['guardian', 'gate_staff'],
        request: {
          tripId: DEMO_TRIP.id,
          riderIds: ['child-1'],
          expectedVersion: 1,
          changeKind: 'gate_pickup',
          collectorActorId: 'collector-1',
          collectorKeyHex: TEST_PUB_COLLECTOR,
          signedByActorId: 'guardian-1',
          signatureHex: TEST_SIG,
        } satisfies UpdatePlanRequest,
        responseStatus: 200,
        response: {
          trip: {
            id: DEMO_TRIP.id,
            date: DEMO_TRIP.date,
            vanId: DEMO_TRIP.vanId,
            vanLabel: DEMO_TRIP.vanLabel,
            driverId: DEMO_TRIP.driverId,
            schoolIds: [...DEMO_TRIP.schoolIds],
            status: 'open',
          },
          rider: { ...DEMO_CHILD_1, planVersion: 2, expectedStages: ['H1', 'H2'] },
          schools: [DEMO_SCHOOL_A],
          actor: DEMO_GUARDIAN_1,
        } satisfies PlanStateResponse,
        failures: [
          {
            name: 'version_conflict',
            status: 409,
            body: { error: 'version_conflict', message: 'Expected plan version does not match current version' },
          },
          {
            name: 'unauthorized_plan_edit',
            status: 403,
            body: { error: 'unauthorized_plan_edit', message: 'Actor is not authorised to edit this child’s plan' },
          },
        ],
      },
    ],
  },

  passes: {
    domain: 'passes',
    planDay: '27 Nov',
    description: 'Collector invite redemption, Midnight pass readiness and atomic one-time pickup spend.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/passes/redeem',
        summary: 'Atomically verify location, holder, live plan version, cached Midnight proof and unused tag.',
        authRoles: ['gate_staff', 'driver', 'collector'],
        request: {
          tripId: DEMO_TRIP.id,
          riderIds: ['child-1'],
          planVersion: 2,
          location: 'school_gate',
          tagHex: 'cc'.repeat(32),
          collectorKeyHex: TEST_PUB_COLLECTOR,
          collectorSignatureHex: TEST_SIG,
          releasingSignatureHex: TEST_SIG,
        } satisfies RedeemPassRequest,
        responseStatus: 200,
        response: {
          passId: 'pass-child-1-v2',
          status: 'used',
          tagHex: 'cc'.repeat(32),
          midnightSpendQueued: true,
          receiptHash: 'dd'.repeat(32),
        } satisfies RedeemPassResponse,
        failures: [
          {
            name: 'pass_already_used',
            status: 409,
            body: { error: 'pass_already_used', message: 'One-time collector credential tag was already spent' },
          },
          {
            name: 'wrong_pickup_location',
            status: 400,
            body: { error: 'wrong_pickup_location', message: 'Pass is bound to school_gate, not home_stop' },
          },
        ],
      },
    ],
  },

  alerts: {
    domain: 'alerts',
    planDay: '27 Nov',
    description: 'Web Push subscriptions, watchdog alarm logs and single-use SMS/in-app acknowledgements.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/alerts/ack',
        summary: 'Consume a single-use alert acknowledgement token and cancel Tier 3 escalation.',
        authRoles: ['guardian', 'driver', 'gate_staff', 'reviewer'],
        request: {
          alertId: 'alert-0001',
          ackToken: 'ack-single-use-token-demo',
          channel: 'sms_link',
        } satisfies AcknowledgeAlertRequest,
        responseStatus: 200,
        response: {
          alertId: 'alert-0001',
          acknowledgedAt: '2026-11-26T02:15:00.000Z',
          escalationCancelled: true,
        } satisfies AcknowledgeAlertResponse,
        failures: [
          {
            name: 'ack_token_expired',
            status: 410,
            body: { error: 'ack_token_expired', message: 'Acknowledgement link has expired or was already used' },
          },
        ],
      },
    ],
  },

  cases: {
    domain: 'cases',
    planDay: '27 Nov',
    description: 'Read mismatch/sweep discrepancy cases and append signed reviewer resolutions (Invariant I6).',
    endpoints: [
      {
        method: 'POST',
        path: '/api/cases/resolve',
        summary: 'Append a reviewer-signed resolution visible to the guardian without altering original records.',
        authRoles: ['reviewer'],
        request: {
          caseId: 'case-mismatch-0001',
          resolutionSummary: 'Verified child physically in classroom with class teacher.',
          resolvedHolder: 'school',
          reviewerKeyHex: TEST_PUB_REVIEWER,
          reviewerSignatureHex: TEST_SIG,
        } satisfies ResolveCaseRequest,
        responseStatus: 201,
        response: {
          resolutionId: 'res-0001',
          caseId: 'case-mismatch-0001',
          status: 'resolved',
          visibleToGuardian: true,
          recordedAt: '2026-11-26T02:20:00.000Z',
        } satisfies ResolveCaseResponse,
        failures: [
          {
            name: 'reviewer_role_required',
            status: 403,
            body: { error: 'reviewer_role_required', message: 'Only a safeguarding reviewer may resolve cases' },
          },
        ],
      },
    ],
  },

  'route-close': {
    domain: 'route-close',
    planDay: '27 Nov',
    description: 'End-of-route sweep check preventing route closure while any rider is still held by the driver (I3).',
    endpoints: [
      {
        method: 'POST',
        path: '/api/trips/:tripId/close',
        summary: 'Close a trip only if zero riders remain with the driver; otherwise block and fire sweep alarm.',
        authRoles: ['driver'],
        request: {
          tripId: DEMO_TRIP.id,
          driverKeyHex: TEST_PUB_DRIVER,
          driverSignatureHex: TEST_SIG,
        } satisfies CloseRouteRequest,
        responseStatus: 200,
        response: {
          tripId: DEMO_TRIP.id,
          closed: true,
          blockedRiderIds: [],
          sweepAlarmTriggered: false,
        } satisfies CloseRouteResponse,
        failures: [
          {
            name: 'end_of_route_sweep_blocked',
            status: 409,
            body: {
              error: 'end_of_route_sweep_blocked',
              message: 'Trip cannot close while one or more riders are still held by the driver',
              details: { blockedRiderIds: ['child-1'], sweepAlarmTriggered: true },
            },
          },
        ],
      },
    ],
  },

  seals: {
    domain: 'seals',
    planDay: '28 Nov',
    description: 'End-of-day Cardano seal outcomes, Midnight receipts and per-family Merkle inclusion paths.',
    endpoints: [
      {
        method: 'GET',
        path: '/api/trips/:tripId/seals',
        summary: 'Serve trip seal status (Complete, Discrepancy or Incomplete), tx receipts and family proofs.',
        authRoles: ['guardian', 'driver', 'gate_staff', 'reviewer'],
        request: null,
        responseStatus: 200,
        response: {
          tripId: DEMO_TRIP.id,
          vanId: DEMO_TRIP.vanId,
          outcome: 'Complete',
          cardanoTxHash: 'ff'.repeat(32),
          midnightReceipts: ['ee'.repeat(32)],
          familyInclusionPath: [
            {
              childRef: 'ref-child-1-demo',
              leafHash: TEST_HASH_H1,
              merkleRoot: TEST_ROOT_A,
              siblings: ['12'.repeat(32)],
            },
          ],
        } satisfies TripSealResponse,
        failures: [
          {
            name: 'seal_not_published',
            status: 404,
            body: { error: 'seal_not_published', message: 'Daily seal has not yet been published for this trip' },
          },
        ],
      },
    ],
  },
};
/**
 * Live Preprod deployments. The collector contract on Midnight (contracts/compact, deployed 28 Nov) must match
 * contracts/compact/preprod-run.json; the Cardano registry (deployed 27 Nov) and the trip-seal validator (rehearsal
 * day sealed 2 Dec) must match contracts/deploy/preprod-plan.json, preprod-run.json and preprod-seal-run.json.
 * The tests check all of them against those records.
 */
export const CHAIN_DEPLOYMENTS: ChainDeployments = {
  midnight: {
    collector: {
      network: 'preprod',
      contractAddress: 'a0d469a4e49bcebe806ff05a3e040d4a93dd40655316584d9b93a03112ac8ddb',
      deployTxHash: '868273f6a531ddc37baa73b7026954e005571bd8ece857785d546b66e628b548',
      deployBlockHeight: 3613751,
      deployedAt: '2026-11-28T09:06:42.000Z',
      circuits: ['publishPlan', 'collect'],
    },
  },
  cardano: {
    registry: {
      network: 'preprod',
      address: 'addr_test1wq59970h87k63h3akwra82xs8htuf9nq2dct2uuf8xdgwrsa84q4n',
      scriptHash: '2852f9f73fada8de3db387d3a8d03dd7c496605370b57389399a870e',
      issuers: [
        { issuerId: 'operator-1', kind: 'operator', policyId: '4016ca4d10efac16faffabc33587b8a8b6294e64cd7ab5b5c18ef8fa' },
        { issuerId: 'operator-2', kind: 'operator', policyId: 'dd431e1a84a4c931b44f10f5cd1e449e6df575f8d778da25993a7775' },
        { issuerId: 'school-a', kind: 'school', policyId: 'c3817f795b45fd16165f658d370a019ad9dcd2f6f664f7e5ce26ce71' },
        { issuerId: 'school-b', kind: 'school', policyId: 'f71a36d43f41743ad9deb38ac7c1d90bba50c3e6b9d4614e9c372004' },
      ],
      deployedAt: '2026-11-27T17:31:43.621Z',
    },
    tripSeal: {
      network: 'preprod',
      policyId: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19f',
      address: 'addr_test1wqzlamuk8wagru8puquqng9yqu9cp2tshvvt95ecj0x6r8c0atrjq',
      coordinatorKeyHash: '540a0b9a06658399a9fc904e5ab3c6a0112ffcc8ee5ae4927b654c54',
      rehearsal: {
        txHash: '56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff',
        dayStart: 1796153978000,
        cutoff: 1796197178000,
        manifestDigest: 'e3e345b53e6ce83aee0767e49ad98f0125def4a8e7f6a38bab229a475e9b3578',
        sealedAt: '2026-12-02T07:43:12.232Z',
        trips: [
          {
            tripId: 'rehearsal-20261202T0739-1',
            tripRef: 'd3c2b4f40feca113342dfb9353d7862340e62f61a0e1a01b809ab12fb1add06c',
            unit: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19fd3c2b4f40feca113342dfb9353d7862340e62f61a0e1a01b809ab12fb1add06c',
            outcome: 'Complete',
            receiptsRoot: '5fa2054c74159d19fb9e062ca3161c379dc77ac9d06e8ff01e935340d0cd4384',
          },
          {
            tripId: 'rehearsal-20261202T0739-2',
            tripRef: 'd3c80c3e9039a6662e7cd4841336d2cc22f7cd161394428080afacd885c02138',
            unit: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19fd3c80c3e9039a6662e7cd4841336d2cc22f7cd161394428080afacd885c02138',
            outcome: 'Discrepancy',
            receiptsRoot: '5d80e937428b27257153f1e3d2802ea4e52c8850f21564311f08d2ce64ed820d',
          },
          {
            tripId: 'rehearsal-20261202T0739-3',
            tripRef: 'f0bf465a2f676059f7bd9a75e64fa949106df68bfba82896a1f54284d1db6011',
            unit: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19ff0bf465a2f676059f7bd9a75e64fa949106df68bfba82896a1f54284d1db6011',
            outcome: 'Incomplete',
            receiptsRoot: '87b3d3cba45855edf26af520fe8251e46acd9798ded481443a2729bb42208d41',
          },
        ],
      },
    },
  },
};
