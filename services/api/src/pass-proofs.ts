import type { PassProofPort } from './routes/pass-proof.js';
import type { TripStore } from './store.js';

// Attaches the pass proof service (contracts/compact) to the running
// coordinator. It is loaded at run time, by path, because it needs the
// compiled Midnight contract, which this package does not build.
//
//   PASS_PROOF_CHAIN=local   default: the compiled contract in memory; every
//                            pass status and reply says `local_adapter`
//   PASS_PROOF_CHAIN=live    Midnight Preprod, with the .env and proof server
//                            from contracts/compact/README.md; the wallet syncs
//                            first (about an hour) and the routes answer 503
//   PASS_PROOF_CHAIN=off     no proof service; the pass proof routes answer 503
//   PASS_PROOF_WORKER_MS     how often the confirmation worker runs (default 20000)

const STARTER = new URL('../../../contracts/compact/src/coordinator-proofs.ts', import.meta.url).href;

interface Starter {
  startPassProofs(opts: {
    mode: 'local' | 'live';
    isGuardianOf: (guardianKey: string, childRefs: string[]) => boolean;
    workerIntervalMs?: number | undefined;
    log?: ((message: string) => void) | undefined;
  }): { port: PassProofPort; ready: Promise<void>; stop(): Promise<void> };
}

export interface AttachedPassProofs {
  port: PassProofPort;
  /** Resolves once the chain is connected; the routes answer 503 until then. */
  ready: Promise<void>;
  stop(): Promise<void>;
}

export async function attachPassProofs(
  store: TripStore,
  env: NodeJS.ProcessEnv,
  log: (message: string) => void,
  loadStarter: () => Promise<Starter> = () => import(STARTER) as Promise<Starter>,
): Promise<AttachedPassProofs | undefined> {
  const mode = (env.PASS_PROOF_CHAIN ?? 'local').trim().toLowerCase();
  if (mode === 'off') {
    log('pass proofs: off (PASS_PROOF_CHAIN=off); the pass proof routes answer 503');
    return undefined;
  }
  if (mode !== 'local' && mode !== 'live') {
    throw new Error(`PASS_PROOF_CHAIN must be local, live or off, not "${env.PASS_PROOF_CHAIN}"`);
  }

  let starter: Starter;
  try {
    starter = await loadStarter();
  } catch (e) {
    log(
      `pass proofs: not attached, the compiled contract is missing (run \`npm run compact:compile -- --skip-zk\`): ${e instanceof Error ? e.message : String(e)}`,
    );
    return undefined;
  }

  const interval = env.PASS_PROOF_WORKER_MS ? Number(env.PASS_PROOF_WORKER_MS) : undefined;
  const handle = starter.startPassProofs({
    mode,
    isGuardianOf: (guardianKey, childRefs) => store.isGuardianKeyForChildren(guardianKey, childRefs),
    workerIntervalMs: interval !== undefined && Number.isFinite(interval) && interval > 0 ? interval : undefined,
    log,
  });
  log(mode === 'live' ? 'pass proofs: connecting to Midnight Preprod (wallet sync, about an hour)' : 'pass proofs: local adapter');
  return { port: handle.port, ready: handle.ready, stop: () => handle.stop() };
}
