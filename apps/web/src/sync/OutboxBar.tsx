import { type Translate, useText } from '../ui/language.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Actor } from '../api.js';
import { Button, StatusBadge } from '../ui/primitives.js';
import { listOutbox, WITNESS_CHANGED } from '../witness/witnessStore.js';
import { flushOutbox, type FlushSummary } from './outbox.js';
import { useAppMode } from '../ui/mode.js';

const RETRY_MS = 30_000;
const MAX_RETRY_MS = 10 * 60_000;
const NEW_PAIR_DELAY_MS = 4_000;
const SKEW_WARN_MS = 120_000;

type Counts = { total: number; fresh: number; waiting: number };

function describe(s: FlushSummary, t: Translate): string {
  if (s.offline) return t('No connection. Handovers are saved on this phone and will send by themselves.');
  if (s.error) return t('Could not send yet. It will try again by itself.');
  const parts: string[] = [];
  if (s.committed) parts.push(t`${s.committed} sent`);
  if (s.waiting) parts.push(t`${s.waiting} waiting`);
  if (s.disputed) parts.push(t`${s.disputed} need checking`);
  return parts.length ? t`Last send: ${parts.join(', ')}.` : t('All sent.');
}

export function OutboxBar({ actor, onOpenRecords }: { actor: Actor; onOpenRecords: () => void }) {
  const t = useText();
  const [counts, setCounts] = useState<Counts>({ total: 0, fresh: 0, waiting: 0 });
  const [online, setOnline] = useState(() => navigator.onLine);
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<FlushSummary | null>(null);
  const timer = useRef<number | null>(null);
  const backoff = useRef({ until: 0, step: RETRY_MS });
  const { isDev } = useAppMode();

  const count = useCallback(async (): Promise<Counts> => {
    try {
      const list = await listOutbox(actor.id);
      const next = {
        total: list.length,
        fresh: list.filter((r) => !r.sync && r.lastError === undefined).length,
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
      if (summary.error) {
        backoff.current = {
          until: Date.now() + backoff.current.step,
          step: Math.min(backoff.current.step * 2, MAX_RETRY_MS),
        };
      } else if (!summary.offline) {
        backoff.current = { until: 0, step: RETRY_MS };
      }
    } finally {
      setSending(false);
      void count();
    }
  }, [actor, count]);

  useEffect(() => {
    void send();

    const onOnline = () => {
      setOnline(true);
      backoff.current = { until: 0, step: RETRY_MS };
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
        if (c.total > 0 && navigator.onLine && Date.now() >= backoff.current.until) void send();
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
  if (!isDev && counts.total === 0 && online) return null;

  return (
    <section className="card compact">
      <div className="check-top">
        <div className="check-top-left">
          <strong>{counts.total > 0 ? t('Waiting To Send') : t('Sending')}</strong>
          <StatusBadge tone={online ? 'pass' : 'danger'}>{online ? 'Online' : 'Offline'}</StatusBadge>
        </div>
        <div className="session-actions">
          <Button
            size="compact"
            variant="primary"
            disabled={sending || counts.total === 0}
            onClick={() => {
              backoff.current = { until: 0, step: RETRY_MS };
              void send();
            }}
          >
            {sending ? t('Sending…') : t('Send Now')}
          </Button>
          <Button size="compact" variant="secondary" onClick={onOpenRecords}>
            {t("History")}
          </Button>
        </div>
      </div>
      <p className="muted">
        {counts.total === 0
          ? t('All handovers have been sent.')
          : t`${counts.total} handover${counts.total === 1 ? '' : 's'} saved on this phone, waiting to send.`}
        {last ? ` ${describe(last, t)}` : ''}
      </p>
      {last?.flagged && <p className="state-box">{t("The safeguarding team will check the timing of this handover.")}</p>}
      {skew !== null && Math.abs(skew) > SKEW_WARN_MS && (
        <p className="state-box state-error">
          {t("This phone's clock is")} {Math.round(Math.abs(skew) / 1000)} {t("seconds off. Set the right time in your phone settings.")}
        </p>
      )}
    </section>
  );
}
