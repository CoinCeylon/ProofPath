import { useCallback, useEffect, useState } from 'react';
import type { Holder } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { TripAuditSection } from './audit/TripAuditSection.js';
import { fingerprint, useActiveSigner } from './device/session.js';
import { explainIncidentError, fetchCases, resolveCase, type CustodyCase } from './incidents/incidentApi.js';
import { AppIcon } from './ui/icons.js';
import { IconButton, DetailHelp, Button, CollapsiblePanel, StatusBadge } from './ui/primitives.js';

const KIND_TEXT: Readonly<Record<CustodyCase['kind'], string>> = {
  gate_mismatch: 'Gate Headcount Mismatch',
  parent_conflict: 'Receipt Conflict',
  claim_dispute: 'Disputed Claim',
  sweep_blocked: 'Route Sweep Blocked',
};

const HOLDERS: Holder[] = ['guardian', 'driver', 'school', 'collector', 'released'];

function Side({ title, actorId, keyHex, root }: { title: string; actorId: string | null; keyHex: string; root?: string | undefined }) {
  return (
    <div className="roster-row-info">
      <strong>{title}</strong>
      <span className="muted">
        {actorId ?? 'Unknown'} · <code>{fingerprint(keyHex)}</code>
      </span>
      {root && (
        <span className="muted">
          Root <code>{root.slice(0, 14)}…</code>
        </span>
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
        <StatusBadge tone={c.status === 'open' ? 'warn' : 'pass'}>{c.status}</StatusBadge>
      </div>
      <p>{c.summary}</p>
      <DetailHelp label="Case Details">
        {c.riderId ?? 'Whole batch'} · {c.schoolId} · {new Date(c.createdAt).toLocaleString()}
      </DetailHelp>

      <CollapsiblePanel title="Signed Claims">
        <div className="btn-grid-2">
          <Side title="Giving Side" actorId={c.giverActorId} keyHex={c.giverKey} root={c.giverObservedRoot} />
          <Side title="Receiving Side" actorId={c.receiverActorId} keyHex={c.receiverKey} root={c.receiverObservedRoot} />
        </div>
        <p className="muted">
          Batch <code>{c.batchReceipt.slice(0, 14)}…</code>
        </p>
      </CollapsiblePanel>

      {c.status === 'resolved' && c.resolution && (
        <p className="state-box">
          Resolved by {c.resolution.reviewerActorId} · Now with <strong>{c.resolution.resolvedHolder}</strong> ·{' '}
          {c.resolution.resolutionSummary}
        </p>
      )}

      {c.status === 'open' && (
        <div className="check-list">
          <label className="field">
            <span>Confirmed Holder Now</span>
            <select value={holder} onChange={(e) => setHolder(e.target.value as Holder)}>
              {HOLDERS.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Resolution Note</span>
            <input value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} />
          </label>
          <Button
            size="full"
            variant="primary"
            disabled={!signer || busy || summary.trim().length === 0}
            onClick={() => void resolve()}
          >
            {busy ? 'Signing…' : 'Sign Resolution'}
          </Button>
          {!signer && <p className="muted">Unlock your signing key in Device Setup first.</p>}
        </div>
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
    <div className="check-list">
      <section className="card">
        <div className="trip-header">
          <div className="session-id">
            <AppIcon name="reviewer" size={26} />
            <div className="trip-title-block">
              <div className="inline-heading">
                <h2>Safeguarding Review</h2>
                <DetailHelp label="About Safeguarding">Mismatches, conflicts, and blocked sweeps.</DetailHelp>
              </div>
            </div>
          </div>
          <IconButton icon="refresh" label="Refresh" onClick={() => void load()} />
        </div>

        <div className="btn-grid-2">
          <Button
            size="grid"
            variant={show === 'open' ? 'primary' : 'secondary'}
            onClick={() => setShow('open')}
          >
            Open Cases
          </Button>
          <Button
            size="grid"
            variant={show === 'resolved' ? 'primary' : 'secondary'}
            onClick={() => setShow('resolved')}
          >
            Resolved
          </Button>
        </div>

        {error && <p className="state-box state-error">{error}</p>}
        {cases === null && !error && <p className="state-box">Loading cases…</p>}
        {cases !== null && cases.length === 0 && (
          <p className="state-box">{show === 'open' ? 'No open cases.' : 'No resolved cases.'}</p>
        )}
        <div className="check-list">
          {cases?.map((c) => <CaseCard key={c.id} c={c} actor={actor} onResolved={() => void load()} />)}
        </div>
      </section>
      <TripAuditSection actor={actor} />
    </div>
  );
}
