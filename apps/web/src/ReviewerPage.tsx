import { useCallback, useEffect, useState } from 'react';
import type { Holder } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { TripAuditSection } from './audit/TripAuditSection.js';
import { fingerprint, useActiveSigner } from './device/session.js';
import { explainIncidentError, fetchCases, resolveCase, type CustodyCase } from './incidents/incidentApi.js';

// The safeguarding reviewer's page (sweep and review). Each case shows the two
// signed claims side by side, exactly as the coordinator recorded them: who
// signed on each side, with which key, and what each side observed. The
// reviewer never edits a claim; they add a resolution signed with this
// phone's key, which becomes a new record on the child's guardian timeline
// and stops the case's alarm from escalating.
// Below the cases, the trip audit shows the day's seal for any trip
// (audit/TripAuditSection.tsx).

const KIND_TEXT: Readonly<Record<CustodyCase['kind'], string>> = {
  gate_mismatch: 'Gate headcount mismatch',
  parent_conflict: 'Parent receipt conflict',
  claim_dispute: 'Disputed claim',
  sweep_blocked: 'End-of-route sweep blocked',
};

const HOLDERS: Holder[] = ['guardian', 'driver', 'school', 'collector', 'released'];

function Side({ title, actorId, keyHex, root }: { title: string; actorId: string | null; keyHex: string; root?: string | undefined }) {
  return (
    <div>
      <strong>{title}</strong>
      <div className="muted">
        {actorId ?? 'unknown account'} · key <code>{fingerprint(keyHex)}</code>
      </div>
      {root && (
        <div className="muted">
          signed list root <code>{root.slice(0, 16)}…</code>
        </div>
      )}
    </div>
  );
}

function CaseCard({ c, actor, onResolved }: { c: CustodyCase; actor: Actor; onResolved: () => void }) {
  const signer = useActiveSigner();
  const [holder, setHolder] = useState<Holder>(c.kind === 'sweep_blocked' ? 'guardian' : 'school');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resolve() {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      await resolveCase(actor, signer, c, holder, summary);
      onResolved();
    } catch (e) {
      setError(explainIncidentError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>
          {KIND_TEXT[c.kind]} · {c.phase}
        </strong>
        <span className={`badge ${c.status === 'open' ? 'badge-running' : 'badge-pass'}`}>{c.status.toUpperCase()}</span>
      </div>
      <p className="muted">
        {c.id} · {c.riderId ?? 'whole batch'} · {c.schoolId} · trip {c.tripId} · {new Date(c.createdAt).toLocaleString()}
      </p>
      <p>{c.summary}</p>

      <div className="trip-header">
        <Side title="Giving Side" actorId={c.giverActorId} keyHex={c.giverKey} root={c.giverObservedRoot} />
        <Side title="Receiving Side" actorId={c.receiverActorId} keyHex={c.receiverKey} root={c.receiverObservedRoot} />
      </div>
      <p className="muted">
        {c.observedBy && `Observed by: ${c.observedBy} · `}batch receipt <code>{c.batchReceipt.slice(0, 16)}…</code>
        {c.claimedParentReceipt && (
          <>
            {' '}
            · claimed parent <code>{c.claimedParentReceipt.slice(0, 12)}…</code> vs current{' '}
            <code>{(c.currentRiderReceipt ?? 'none').slice(0, 12)}…</code>
          </>
        )}
      </p>

      {c.status === 'resolved' && c.resolution && (
        <p className="state-box">
          Resolved by {c.resolution.reviewerActorId} (<code>{fingerprint(c.resolution.reviewerKeyHex)}</code>) at{' '}
          {new Date(c.resolution.resolvedAt).toLocaleString()} · now with <strong>{c.resolution.resolvedHolder}</strong> ·{' '}
          {c.resolution.resolutionSummary}
        </p>
      )}

      {c.status === 'open' && (
        <>
          <label className="field">
            <span>Who Holds the Child Now (After Checking)</span>
            <select value={holder} onChange={(e) => setHolder(e.target.value as Holder)}>
              {HOLDERS.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>What You Found and Did</span>
            <input value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} />
          </label>
          <button type="button" disabled={!signer || busy || summary.trim().length === 0} onClick={() => void resolve()}>
            {busy ? 'Signing…' : 'Sign the resolution'}
          </button>
          {!signer && <p className="muted">Unlock this phone&apos;s key in Device Setup to sign a resolution.</p>}
        </>
      )}
      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}

export function ReviewerPage({ actor }: { actor: Actor }) {
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const [cases, setCases] = useState<CustodyCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCases(await fetchCases(actor, { status: show }));
      setError(null);
    } catch (e) {
      setError(explainIncidentError(e));
    }
  }, [actor, show]);

  useEffect(() => {
    setCases(null);
    void load();
  }, [load]);

  return (
    <>
      <section className="card">
        <div className="trip-header">
          <div>
            <h2>Safeguarding Review</h2>
            <p className="muted">Cases opened by mismatched headcounts, conflicting receipts and blocked route closes.</p>
          </div>
          <div className="trip-actions">
            <select aria-label="Which cases" value={show} onChange={(e) => setShow(e.target.value as 'open' | 'resolved')}>
              <option value="open">Open cases</option>
              <option value="resolved">Resolved cases</option>
            </select>
            <button type="button" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        </div>

        {error && <p className="state-box state-error">{error}</p>}
        {cases === null && !error && <p className="state-box">Loading cases…</p>}
        {cases !== null && cases.length === 0 && (
          <p className="state-box">{show === 'open' ? 'No open cases.' : 'No resolved cases yet.'}</p>
        )}
        <div className="check-list">
          {cases?.map((c) => <CaseCard key={c.id} c={c} actor={actor} onResolved={() => void load()} />)}
        </div>
      </section>
      <TripAuditSection actor={actor} />
    </>
  );
}