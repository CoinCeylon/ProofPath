import type { FastifyInstance, FastifyRequest } from 'fastify';
import { fromHex, type WitnessUploadAuth } from '@proofpath/protocol';

// The coordinator's door to the pass proof service (contracts/compact,
// pass-service.ts), which needs the compiled Midnight contract and so is
// passed in rather than imported. Without one these routes answer 503.
//
//   POST /api/passes/:passId/witness   the collector's phone sends its pass
//                                      secret once, signed with its device key
//   GET  /api/passes/:passId/proof     where the pass stands: pending, ready,
//                                      stale or used, and the chain transactions
//
// The witness route never logs: its log level is silent, the secret is decoded
// and handed over at once, and the service wipes it after proving. Nothing in a
// reply ever repeats it.

export interface PassProofError {
  ok: false;
  statusCode: number;
  error: string;
  message: string;
}

/** What the API needs from PassProofService; its own class satisfies this. */
export interface PassProofPort {
  readonly mode: 'live' | 'local_adapter';
  acceptWitness(passId: string, auth: WitnessUploadAuth, secret: Uint8Array): Promise<{ ok: true; pass: unknown } | PassProofError>;
  status(passId: string): unknown;
}

interface WitnessBody {
  auth?: Partial<WitnessUploadAuth>;
  secret?: unknown;
}

const HEX = (len: number) => new RegExp(`^[0-9a-f]{${len * 2}}$`);

function isLoopback(req: FastifyRequest): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function overHttps(req: FastifyRequest): boolean {
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
  return req.protocol === 'https' || forwarded === 'https';
}

export function registerPassProofRoutes(app: FastifyInstance, proofs: PassProofPort | undefined): void {
  const unavailable = { error: 'proof_service_unavailable', message: 'The pass proof service is not running on this coordinator.' };

  app.post<{ Params: { passId: string }; Body: WitnessBody }>(
    '/api/passes/:passId/witness',
    { logLevel: 'silent', bodyLimit: 4096 },
    async (req, reply) => {
      if (!proofs) return reply.code(503).send(unavailable);
      if (!overHttps(req) && !isLoopback(req)) {
        return reply.code(403).send({ error: 'https_required', message: 'Send the pass witness over HTTPS only.' });
      }
      const body = req.body ?? {};
      const auth = body.auth ?? {};
      const secretHex = body.secret;
      // Drop the body's reference to the secret before anything else can see it.
      delete body.secret;
      if (
        typeof secretHex !== 'string' ||
        !HEX(32).test(secretHex) ||
        typeof auth.bindingDigest !== 'string' ||
        !HEX(32).test(auth.bindingDigest) ||
        typeof auth.issuedAt !== 'number' ||
        typeof auth.nonce !== 'string' ||
        !HEX(16).test(auth.nonce) ||
        typeof auth.signature !== 'string' ||
        !HEX(64).test(auth.signature)
      ) {
        return reply.code(400).send({ error: 'malformed_request', message: 'auth { bindingDigest, issuedAt, nonce, signature } and a 32-byte hex secret are required.' });
      }
      const res = await proofs.acceptWitness(
        req.params.passId,
        { bindingDigest: auth.bindingDigest, issuedAt: auth.issuedAt, nonce: auth.nonce, signature: auth.signature },
        fromHex(secretHex, 32),
      );
      if (!res.ok) return reply.code(res.statusCode).send({ error: res.error, message: res.message });
      return reply.code(200).send({ pass: res.pass, mode: proofs.mode });
    },
  );

  app.get<{ Params: { passId: string } }>('/api/passes/:passId/proof', async (req, reply) => {
    if (!proofs) return reply.code(503).send(unavailable);
    const pass = proofs.status(req.params.passId);
    if (!pass) return reply.code(404).send({ error: 'pass_not_found', message: 'No approved pass with this id.' });
    return reply.code(200).send({ pass, mode: proofs.mode });
  });
}
