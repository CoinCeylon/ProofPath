import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ROLES, type Role } from '@proofpath/protocol';
import type { Actor, TripStore } from '../store.js';

export type AuthResult =
  | { ok: true; actor: Actor }
  | { ok: false; statusCode: 401 | 403; error: string; message: string };

function readHeader(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Shared actor header authenticator used across all role-scoped coordinator endpoints. */
export function authenticateActor(req: FastifyRequest, store: TripStore): AuthResult {
  const actorId = readHeader(req, 'x-actor-id');
  if (!actorId) {
    return {
      ok: false,
      statusCode: 401,
      error: 'unauthorized',
      message: 'Missing x-actor-id header',
    };
  }

  const actor = store.getActor(actorId);
  if (!actor) {
    return {
      ok: false,
      statusCode: 401,
      error: 'unknown_actor',
      message: `Unknown actor: ${actorId}`,
    };
  }

  const claimedRole = readHeader(req, 'x-role');
  if (claimedRole !== undefined) {
    if (!ROLES.includes(claimedRole as Role) || claimedRole !== actor.role) {
      return {
        ok: false,
        statusCode: 403,
        error: 'role_mismatch',
        message: 'Claimed role does not match actor registration',
      };
    }
  }

  const claimedSchoolId = readHeader(req, 'x-school-id');
  if (actor.role === 'gate_staff') {
    if (!actor.schoolId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'missing_school_scope',
        message: 'Gate staff actor is not assigned to a school',
      };
    }
    if (claimedSchoolId !== undefined && claimedSchoolId !== actor.schoolId) {
      return {
        ok: false,
        statusCode: 403,
        error: 'school_scope_mismatch',
        message: 'Gate staff cannot request another school scope',
      };
    }
  }

  return { ok: true, actor };
}

export function sendAuthError(reply: FastifyReply, result: Extract<AuthResult, { ok: false }>) {
  return reply.code(result.statusCode).send({
    error: result.error,
    message: result.message,
  });
}

export function registerRosterRoutes(app: FastifyInstance, store: TripStore): void {
  app.get('/api/demo/actors', async () => ({
    actors: store.listActors().map(({ id, role, displayName, schoolId, vanId, publicKeyHex }) => ({
      id,
      role,
      displayName,
      ...(schoolId !== undefined ? { schoolId } : {}),
      ...(vanId !== undefined ? { vanId } : {}),
      ...(publicKeyHex !== undefined ? { publicKeyHex } : {}),
    })),
    schools: store.getSchools(),
    vans: store.getVans(),
  }));

  app.get('/api/trips', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    return {
      actor: auth.actor,
      trips: store.getTripsForActor(auth.actor),
    };
  });

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/roster', async (req, reply) => {
    const auth = authenticateActor(req, store);
    if (!auth.ok) return sendAuthError(reply, auth);

    const roster = store.getRosterForActor(req.params.tripId, auth.actor);
    if (!roster) {
      return reply.code(404).send({
        error: 'trip_not_found',
        message: `Trip not found: ${req.params.tripId}`,
      });
    }

    if (auth.actor.role === 'driver' && !store.isDriverOnTrip(req.params.tripId, auth.actor.id)) {
      return reply.code(403).send({
        error: 'forbidden',
        message: 'Driver is not assigned to this trip',
      });
    }

    return {
      actor: auth.actor,
      trip: roster.trip,
      schools: roster.schools,
      riders: roster.riders,
    };
  });
}
