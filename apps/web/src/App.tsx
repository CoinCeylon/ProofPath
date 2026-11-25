import { useEffect, useState } from 'react';
import { PHASES, PHASE_RULES, PROTOCOL_VERSION } from '@proofpath/protocol';

type ApiState =
  | { status: 'loading' }
  | { status: 'ok'; protocolVersion: number }
  | { status: 'error'; message: string };

// Web shell. The five role routes, roster rows and phone capability checks
// are built on top of this in the 25 Nov web shell task.
export function App() {
  const [api, setApi] = useState<ApiState>({ status: 'loading' });

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((body: { protocolVersion: number }) => setApi({ status: 'ok', protocolVersion: body.protocolVersion }))
      .catch((e: unknown) => setApi({ status: 'error', message: e instanceof Error ? e.message : String(e) }));
  }, []);

  const mismatch = api.status === 'ok' && api.protocolVersion !== PROTOCOL_VERSION;

  return (
    <main>
      <h1>ProofPath</h1>
      <p>Verifiable custody for school transport</p>

      <section>
        <h2>Coordinator</h2>
        {api.status === 'loading' && <p>Connecting…</p>}
        {api.status === 'error' && <p>Unreachable ({api.message}). Is the API running?</p>}
        {api.status === 'ok' && !mismatch && <p>Connected · protocol v{api.protocolVersion}</p>}
        {mismatch && (
          <p>
            Protocol mismatch: app v{PROTOCOL_VERSION}, coordinator v{api.status === 'ok' ? api.protocolVersion : '?'}
          </p>
        )}
      </section>

      <section>
        <h2>Custody path</h2>
        <ol>
          {PHASES.map((p) => (
            <li key={p}>
              <strong>{p}</strong> {PHASE_RULES[p].name} · {PHASE_RULES[p].giver.join('/')} →{' '}
              {PHASE_RULES[p].receiver.join('/')}
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
