import { useText } from './ui/language.js';
import { useCallback, useEffect, useState } from 'react';
import type { Holder } from '@proofpath/protocol';
import type { Actor } from './api.js';
import { TripAuditSection } from './audit/TripAuditSection.js';
import { fingerprint, useActiveSigner } from './device/session.js';
import { explainIncidentError, fetchCases, resolveCase, type CustodyCase } from './incidents/incidentApi.js';
import { AppIcon } from './ui/icons.js';
import { IconButton, DetailHelp, Button, CollapsiblePanel, StatusBadge } from './ui/primitives.js';
import { useAppMode } from './ui/mode.js';

const KIND_TEXT: Readonly<Record<CustodyCase['kind'], string>> = {
  gate_mismatch: 'Gate Count Does Not Match',
  parent_conflict: 'Records Do Not Match',
  claim_dispute: 'Handover Disputed',
  sweep_blocked: 'Child Left On Van',
};

const HOLDERS: Holder[] = ['guardian', 'driver', 'school', 'collector', 'released'];
const HOLDER_TEXT: Readonly<Record<Holder, string>> = {
  guardian: 'Parent',
  driver: 'Driver',
  school: 'School',
  collector: 'Collector',
  released: 'Walked Home Alone',
};

function Side({ title, actorId, keyHex, root }: { title: string; actorId: string | null; keyHex: string; root?: string | undefined }) {
  const t = useText();
  const { isDev } = useAppMode();
  return (
    <div className="roster-row-info">
      <strong>{title}</strong>
      <span className="muted">
        {actorId ?? t('Unknown')}
        {isDev && <> · <code>{fingerprint(keyHex)}</code></>}
      </span>
      {isDev && root && (
        <span className="muted">
          Root <code>{root.slice(0, 14)}…</code>
        </span>
      )}
    </div>
  );
}

function CaseCard({ c, actor, onResolved }: { c: CustodyCase; actor: Actor; onResolved: () => void }) {
  const t = useText();
  const { isDev } = useAppMode();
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
          {t(KIND_TEXT[c.kind])}
        </strong>
        <StatusBadge tone={c.status === 'open' ? 'warn' : 'pass'}>{c.status === 'open' ? t('Open') : t('Resolved')}</StatusBadge>
      </div>
      <p>{c.summary}</p>
      <DetailHelp label={t("Case Details")}>
        {c.riderId ?? t('Whole gate list')} · {c.schoolId} · {new Date(c.createdAt).toLocaleString()}{isDev && ` · ${c.phase}`}
      </DetailHelp>

      <CollapsiblePanel title={t("Who Was Involved")}>
        <div className="btn-grid-2">
          <Side title={t("Handing Over")} actorId={c.giverActorId} keyHex={c.giverKey} root={c.giverObservedRoot} />
          <Side title={t("Receiving")} actorId={c.receiverActorId} keyHex={c.receiverKey} root={c.receiverObservedRoot} />
        </div>
        {isDev && (
          <p className="muted">
            Batch <code>{c.batchReceipt.slice(0, 14)}…</code>
          </p>
        )}
      </CollapsiblePanel>

      {c.status === 'resolved' && c.resolution && (
        <p className="state-box">
          {t("Resolved by")} {c.resolution.reviewerActorId} {t("· Now with")} <strong>{t(HOLDER_TEXT[c.resolution.resolvedHolder])}</strong> ·{' '}
          {c.resolution.resolutionSummary}
        </p>
      )}

      {c.status === 'open' && (
        <div className="check-list">
          <label className="field">
            <span>{t("Who Has The Child Now?")}</span>
            <select value={holder} onChange={(e) => setHolder(e.target.value as Holder)}>
              {HOLDERS.map((h) => (
                <option key={h} value={h}>
                  {t(HOLDER_TEXT[h])}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t("What Happened")}</span>
            <input value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} />
          </label>
          <Button
            size="full"
            variant="primary"
            disabled={!signer || busy || summary.trim().length === 0}
            onClick={() => void resolve()}
          >
            {busy ? t('Saving…') : t('Close Case')}
          </Button>
          {!signer && <p className="muted">{t("Enter your PIN in My Phone first.")}</p>}
        </div>
      )}
      {error && <p className="state-box state-error">{t(error)}</p>}
    </div>
  );
}

export function ReviewerPage({ actor }: { actor: Actor }) {
  const t = useText();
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
                <h2>{t("Safeguarding")}</h2>
                <DetailHelp label={t("About Safeguarding")}>{t("Cases appear here when phones disagree about a child, or a child is left on the van. Check what happened and close the case.")}</DetailHelp>
              </div>
            </div>
          </div>
          <IconButton icon="refresh" label={t("Refresh")} onClick={() => void load()} />
        </div>

        <div className="btn-grid-2">
          <Button
            size="grid"
            variant={show === 'open' ? 'primary' : 'secondary'}
            onClick={() => setShow('open')}
          >
            {t("Open Cases")}
          </Button>
          <Button
            size="grid"
            variant={show === 'resolved' ? 'primary' : 'secondary'}
            onClick={() => setShow('resolved')}
          >
            {t("Resolved")}
          </Button>
        </div>

        {error && <p className="state-box state-error">{t(error)}</p>}
        {cases === null && !error && <p className="state-box">{t("Loading cases…")}</p>}
        {cases !== null && cases.length === 0 && (
          <p className="state-box">{show === 'open' ? t('No open cases.') : t('No resolved cases.')}</p>
        )}
        <div className="check-list">
          {cases?.map((c) => <CaseCard key={c.id} c={c} actor={actor} onResolved={() => void load()} />)}
        </div>
      </section>
      <TripAuditSection actor={actor} />
    </div>
  );
}
