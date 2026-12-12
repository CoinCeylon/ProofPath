import { useText } from '../ui/language.js';
import { saltedOrder, verifyGateEvidence } from '@proofpath/protocol';
import { fingerprint } from '../device/session.js';
import type { GateClaimRecord } from './auditApi.js';
import { useAppMode } from '../ui/mode.js';

// Independent gate lists, side by side. At H2 and H3 each phone signed its
// OWN list of the children it saw; neither phone could see the other's list.
// For every batch this page re-checks, on this phone, both signatures and
// that each signed root really is the list shown (verifyGateEvidence), then
// lays the two lists out child by child:
//   both          ticked on both phones (only these could move)
//   receiver only ticked on the receiving phone only  } a mismatch: the child
//   giver only    ticked on the giving phone only     } kept its holder and a
//                                                        case was opened
//   neither       on the roster but ticked by neither phone

type Row = { ref: string; receiver: boolean; giver: boolean };

function verdict(r: Row): { text: string; cls: string } {
  if (r.receiver && r.giver) return { text: 'both', cls: 'badge-pass' };
  if (r.receiver) return { text: 'receiver only', cls: 'badge-fail' };
  if (r.giver) return { text: 'giver only', cls: 'badge-fail' };
  return { text: 'neither', cls: 'badge-idle' };
}

function BatchLists({ claim, nameOf }: { claim: GateClaimRecord; nameOf: (ref: string) => string }) {
  const t = useText();
  const { isDev } = useAppMode();
  const e = claim.evidence;
  const check = verifyGateEvidence(e);
  const receiverSet = new Set(e.receiverObserved);
  const giverSet = new Set(e.giverObserved);
  const rows: Row[] = saltedOrder(e.roster).map((ref) => ({ ref, receiver: receiverSet.has(ref), giver: giverSet.has(ref) }));
  const oneSided = rows.filter((r) => r.receiver !== r.giver).length;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>
          {claim.phase} · {claim.schoolId} · Batch {claim.batchId}
        </strong>
        <span className={`badge ${oneSided === 0 ? 'badge-pass' : 'badge-fail'}`}>
          {oneSided === 0 ? t('Lists Agree') : t`${oneSided} On One List Only`}
        </span>
      </div>
      <p className="muted">
        {claim.receivingActorId ?? e.offer.receiverRole} {t("ticked")} {e.receiverObserved.length} ·{' '}
        {claim.givingActorId ?? e.offer.giverRole} {t("ticked")} {e.giverObserved.length} · {e.roster.length} {t("children ·")}{' '}
        {new Date(claim.committedAt).toLocaleString()}
        {isDev && <> · keys <code>{fingerprint(e.offer.receiverKey)}</code> / <code>{fingerprint(e.ret.giverKey)}</code> · plan v{claim.planVersion}</>}
      </p>
      <p className={`state-box ${check.ok ? '' : 'state-error'}`}>
        {check.ok
          ? t('Checked: both phones signed these lists and nothing was changed.')
          : t`Warning: these lists could not be checked.${isDev ? ` (${check.errors.join(', ')})` : ''}`}
      </p>
      <div className="table-scroll" role="region" aria-label={t("Gate List Comparison")} tabIndex={0}>
        <table className="audit-table">
          <thead>
            <tr>
              <th>{t("Child")}</th>
              <th>{t("Receiving Phone")}</th>
              <th>{t("Giving Phone")}</th>
              <th>{t("Result")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const v = verdict(r);
              return (
                <tr key={r.ref}>
                  <td>{nameOf(r.ref)}</td>
                  <td>{r.receiver ? '✓' : '—'}</td>
                  <td>{r.giver ? '✓' : '—'}</td>
                  <td>
                    <span className={`badge ${v.cls}`}>{t(v.text)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {claim.caseIds.length > 0 && <p className="muted">{t("Review case(s) opened:")} {claim.caseIds.join(', ')}</p>}
    </div>
  );
}

export function GateListsCompare({ claims, nameOf }: { claims: GateClaimRecord[]; nameOf: (ref: string) => string }) {
  const t = useText();
  if (claims.length === 0) return <p className="state-box">{t("No gate lists on this trip yet.")}</p>;
  const sorted = [...claims].sort((a, b) => a.phase.localeCompare(b.phase) || a.schoolId.localeCompare(b.schoolId));
  return (
    <>
      {sorted.map((c) => (
        <BatchLists key={c.claimId} claim={c} nameOf={nameOf} />
      ))}
    </>
  );
}