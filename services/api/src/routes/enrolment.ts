import type { FastifyInstance } from 'fastify';
import type { Role, SignedRegistryAction } from '@proofpath/protocol';
import type { EnrolDeviceKeyInput, TripStore } from '../store.js';
import { authenticateActor, sendAuthError } from './roster.js';

// ============================================================================
// 26 Nov — Key Enrolment & Credential Registry Routes
//   - GET  /api/keys              (list enrolled device keys for actor / reviewer)
//   - POST /api/keys/enrol        (register or replace guardian, driver & staff keys)
//   - GET  /api/registry          (snapshot of approved operators, active, expired & revoked keys)
//   - POST /api/registry/actions  (authorise & apply signed issuer mint, burn, approve, remove_approval)
// ============================================================================

interface EnrolBody {
  actorId?: string;
  role?: Role;
  publicKeyHex?: string;
  deviceLabel?: string;
  replacesKeyHex?: string;
  signedAction?: SignedRegistryAction;
  burnReplacedAction?: SignedRegistryAction;
}

interface RegistryActionBody {
  signedAction?: SignedRegistryAction;
  action?: SignedRegistryAction['action'];
  signature?: string;
  holderActorId?: string;
}

export function registerEnrolmentRoutes(app: FastifyInstance, store: TripStore): void {
  app.get('/api/keys', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return {
      keys: store.listKeysForActor(auth.actor),
    };
  });

  app.post<{ Body: EnrolBody }>('/api/keys/enrol', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const body = req.body ?? {};
    if (
      typeof body.actorId !== 'string' ||
      typeof body.role !== 'string' ||
      typeof body.publicKeyHex !== 'string' ||
      typeof body.deviceLabel !== 'string'
    ) {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'actorId, role, publicKeyHex and deviceLabel are required',
      });
    }

    const input: EnrolDeviceKeyInput = {
      actorId: body.actorId,
      role: body.role,
      publicKeyHex: body.publicKeyHex,
      deviceLabel: body.deviceLabel,
      ...(body.replacesKeyHex !== undefined ? { replacesKeyHex: body.replacesKeyHex } : {}),
      ...(body.signedAction !== undefined ? { signedAction: body.signedAction } : {}),
      ...(body.burnReplacedAction !== undefined ? { burnReplacedAction: body.burnReplacedAction } : {}),
    };

    const result = store.enrolDeviceKey(auth.actor, input);
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
        ...(result.details !== undefined ? { details: result.details } : {}),
      });
    }

    return reply.code(201).send({
      keyId: result.keyId,
      actorId: result.actorId,
      role: result.role,
      publicKeyHex: result.publicKeyHex,
      status: result.status,
      enrolledAt: result.enrolledAt,
      disabledKeyIds: result.disabledKeyIds,
    });
  });

  app.get('/api/registry', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return store.getRegistrySnapshot();
  });

  // Issuer-signed actions carry cryptographic Ed25519 proof from the operator or school issuer key
  app.post<{ Body: RegistryActionBody }>('/api/registry/actions', async (req, reply) => {
    const body = req.body ?? {};
    const signed: SignedRegistryAction | undefined =
      body.signedAction ??
      (body.action && typeof body.signature === 'string'
        ? { action: body.action, signature: body.signature }
        : undefined);

    if (!signed || typeof signed !== 'object' || !signed.action || typeof signed.signature !== 'string') {
      return reply.code(400).send({
        error: 'malformed_request',
        message: 'Expected a SignedRegistryAction ({ action, signature })',
      });
    }

    const result = store.submitRegistryAction(signed, body.holderActorId);
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        message: result.message,
      });
    }

    return reply.code(200).send({
      ok: true,
      actionId: result.actionId,
      registry: result.registry,
    });
  });
}