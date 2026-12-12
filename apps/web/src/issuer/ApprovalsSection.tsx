import { useText } from '../ui/language.js';
import { useState } from 'react';
import type { IssuerKind } from '@proofpath/protocol';
import type { RegistrySnapshot } from '../registryApi.js';
import type { Act } from './issuers.js';

// Which van operators a school approves, as the coordinator holds it. Only a
// school can approve or remove an operator; removing it stops that operator's
// drivers signing for the school.

export function ApprovalsSection({
  reg,
  issuerId,
  kind,
  disabled,
  act,
}: {
  reg: RegistrySnapshot;
  issuerId: string;
  kind: IssuerKind;
  disabled: boolean;
  act: Act;
}) {
  const t = useText();
  const operators = reg.issuers.filter((i) => i.kind === 'operator').map((i) => i.id);
  const mine = reg.approvedOperators.filter((a) => (kind === 'school' ? a.schoolId === issuerId : a.operatorId === issuerId));
  const notYet = operators.filter((op) => !mine.some((a) => a.operatorId === op));
  const [pick, setPick] = useState('');
  const chosen = notYet.includes(pick) ? pick : notYet[0] ?? '';

  return (
    <div className="check-row">
      <strong>{kind === 'school' ? t('Approved Van Operators') : t('Schools That Approve This Operator')}</strong>
      {mine.length === 0 ? (
        <p className="muted">{t("None.")}</p>
      ) : (
        <ul className="roster-list">
          {mine.map((a) => (
            <li key={`${a.schoolId}-${a.operatorId}`} className="roster-row">
              <span>
                {kind === 'school' ? a.operatorId : a.schoolId}{' '}
                <span className="muted">since {new Date(a.approvedAt).toLocaleString()}</span>
              </span>
              {kind === 'school' && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    void act(
                      (base) => ({ type: 'remove_approval', ...base, operatorId: a.operatorId }),
                      `Removed approval of ${a.operatorId}. Its drivers can no longer sign for this school.`,
                    )
                  }
                >
                  {t("Remove Approval")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {kind === 'school' && notYet.length > 0 && (
        <div className="trip-actions">
          <select aria-label={t("Operator to approve")} value={chosen} onChange={(e) => setPick(e.target.value)}>
            {notYet.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={disabled || !chosen}
            onClick={() =>
              void act((base) => ({ type: 'approve', ...base, operatorId: chosen }), `Approved ${chosen}`)
            }
          >
            {t("Approve Operator")}
          </button>
        </div>
      )}
      {kind === 'operator' && (
        <p className="muted">{t("Only a school can approve or remove an operator.")}</p>
      )}
    </div>
  );
}