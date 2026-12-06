import { useCallback, useEffect, useRef, useState } from 'react';
import type { Actor } from '../api.js';
import { listOutbox, WITNESS_CHANGED } from '../witness/witnessStore.js';
import { flushOutbox, type FlushSummary } from './outbox.js';

// Runs the outbox for the signed-in account and shows what is still waiting.
// The outbox is sent:
//   - when the app opens (or this account signs in),
//   - when the phone comes back online,
//   - a few seconds after a new pair is kept that has not been sent yet,
//   - every 30 seconds while something is waiting,
//   - and when the person taps "Send now".
// A pair the coordinator is holding for its parent is retried on the timer,
// not on every change, so the phone does not send in a loop.

const RETRY_MS = 30_000;
const NEW_PAIR_DELAY_MS = 4_000;
/** Clock difference worth telling the person about (the coordinator flags 2 minutes). */
const SKEW_WARN_MS = 120_000;

type Counts = { total: number; fresh: number; waiting: number };

function describe(s: FlushSummary): string {
  if (s.offline) return 'No connection to the coordinator. The signed pairs stay on this phone and will be sent later.';
  if (s.error) return `The coordinator could not take them: ${s.error}`;
  const parts: string[] = [];
  if (s.committed) parts.push(`${s.committed} recorded`);
  if (s.waiting) parts.push(`${s.waiting} held for an earlier handover`);
  if (s.disputed) parts.push(`${s.disputed} disputed (see My Records)`);
  return parts.length ? `Last send: ${parts.join(', ')}.` : 'Nothing to send.';
}

export function OutboxBar({ actor, onOpenRecords }: { actor: Actor; onOpenRecords: () => void }) {
  const [counts, setCounts] = useState<Counts>({ total: 0, fresh: 0, waiting: 0 });
  const [online, setOnline] = useState(() => navigator.onLine);
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<FlushSummary | null>(null);
  const timer = useRef<number | null>(null);

  const count = useCallback(async (): Promise<Counts> => {
    try {
      const list = await listOutbox(actor.id);
      const next = {
        total: list.length,
        fresh: list.filter((r) => !r.sync).length,
        waiting: list.filter((r) => r.sync === 'waiting_parent').length,
      };
      setCounts(next);
      return next;
    } catch {
      return { total: 0, fresh: 0, waiting: 0 };
    }
  }, [actor.id]);

  const send = useCallback(async () => {
    setSending(true);
    try {
      const summary = await flushOutbox(actor);
      if (summary.attempted > 0) setLast(summary);
    } finally {
      setSending(false);
      void count();
    }
  }, [actor, count]);

  useEffect(() => {
    // Opening the app (or signing in) sends whatever is waiting.
    void send();

    const onOnline = () => {
      setOnline(true);
      void send();
    };
    const onOffline = () => setOnline(false);
    const onChanged = () => {
      void count().then((c) => {
        if (c.fresh === 0 || timer.current !== null) return;
        timer.current = window.setTimeout(() => {
          timer.current = null;
          void send();
        }, NEW_PAIR_DELAY_MS);
      });
    };
    const retry = window.setInterval(() => {
      void count().then((c) => {
        if (c.total > 0 && navigator.onLine) void send();
      });
    }, RETRY_MS);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(WITNESS_CHANGED, onChanged);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(WITNESS_CHANGED, onChanged);
      window.clearInterval(retry);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
  }, [count, send]);

  const skew = last?.clockSkewMs ?? null;
  if (counts.total === 0 && !last && online) return null;

  return (
    <section className="card">
      <div className="trip-header">
        <div>
          <strong>Outbox</strong>{' '}
          <span className={`badge ${online ? 'badge-pass' : 'badge-fail'}`}>{online ? 'ONLINE' : 'OFFLINE'}</span>
          <p className="muted">
            {counts.total === 0
              ? 'Every signed handover on this phone has reached the coordinator.'
              : `${counts.total} signed handover(s) waiting on this phone` +
                (counts.waiting ? `, ${counts.waiting} held by the coordinator for an earlier handover` : '') +
                '.'}
          </p>
          {last && <p className="muted">{describe(last)}</p>}
          {last?.flagged && <p className="state-box">The coordinator sent at least one pair to review (timing).</p>}
          {skew !== null && Math.abs(skew) > SKEW_WARN_MS && (
            <p className="state-box state-error">
              This phone&apos;s clock is {Math.round(Math.abs(skew) / 1000)}s {skew > 0 ? 'ahead of' : 'behind'} the
              coordinator. Handovers signed with it are checked by a reviewer.
            </p>
          )}
        </div>
        <div className="trip-actions">
          <button type="button" disabled={sending || counts.total === 0} onClick={() => void send()}>
            {sending ? 'Sending…' : 'Send now'}
          </button>
          <button type="button" onClick={onOpenRecords}>
            My Records
          </button>
        </div>
      </div>
    </section>
  );
}