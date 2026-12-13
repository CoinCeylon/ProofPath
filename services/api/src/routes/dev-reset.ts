import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { TripStore } from '../store.js';

// Developer mode's Reset Server: puts the coordinator back to the trip's seed,
// so every handover, case, alert and linked phone is gone and the day can be
// run again from the start.
//
// Off unless RESET_CODE is set (12 characters or more), and every reset must
// send that code, so someone who only knows the staging address can't wipe it.
// Five wrong codes turn it off until the coordinator restarts.
//
// It refuses once the trip has a collector pass or a seal: Midnight only
// accepts higher plan versions for a trip and Cardano seals a trip once, so a
// reset trip couldn't use either again. Make a new trip instead
// (staging/dated-seed.ts).

export const MIN_RESET_CODE_LENGTH = 12;
const MAX_WRONG_CODES = 5;

export interface DevResetOptions {
  code: string | undefined;
  reseed: () => void;
}

function digest(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

export function registerDevResetRoutes(app: FastifyInstance, store: TripStore, opts: DevResetOptions): void {
  const code = opts.code && opts.code.length >= MIN_RESET_CODE_LENGTH ? opts.code : undefined;
  let wrongCodes = 0;

  app.get('/api/dev/reset', async () => ({ enabled: code !== undefined && wrongCodes < MAX_WRONG_CODES }));

  app.post('/api/dev/reset', async (req, reply) => {
    if (!code) {
      return reply.code(404).send({
        error: 'reset_off',
        message: `Server reset is off. Set RESET_CODE (${MIN_RESET_CODE_LENGTH} characters or more) in .env and restart the server.`,
      });
    }
    if (wrongCodes >= MAX_WRONG_CODES) {
      return reply.code(423).send({
        error: 'reset_locked',
        message: 'Too many wrong reset codes. Restart the server to try again.',
      });
    }

    const given = (req.body as { code?: unknown } | null | undefined)?.code;
    if (typeof given !== 'string' || !timingSafeEqual(digest(given), digest(code))) {
      wrongCodes += 1;
      return reply.code(403).send({ error: 'wrong_code', message: 'Wrong reset code.' });
    }

    const state = store.readState();
    if ((state.collectorPasses ?? []).length > 0 || (state.tripSeals ?? []).length > 0) {
      return reply.code(409).send({
        error: 'trip_on_chain',
        message:
          'This trip already has a collector pass or a seal on chain, so it can’t be run again. Make a new trip instead (staging/dated-seed.ts).',
      });
    }

    opts.reseed();
    wrongCodes = 0;
    req.log.warn('Server reset to the trip seed from Developer mode');
    return { reset: true, trips: store.readState().trips.map((t) => t.id) };
  });
}
