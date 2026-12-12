import { useText } from '../ui/language.js';
import type { Duty } from './useDuty.js';
import { Button, StatusBadge } from '../ui/primitives.js';

export function DutyCard({
  duty,
  variant = 'card',
}: {
  duty: Duty;
  variant?: 'card' | 'banner';
}) {
  const t = useText();
  if (variant === 'banner') {
    return (
      <>
        <div className="route-banner-actions">
          <span className={`route-shift-pill ${duty.onDuty ? 'route-shift-on' : 'route-shift-off'}`}>
            {duty.onDuty ? t('On Shift') : t('Off Shift')}
          </span>
          {duty.onDuty ? (
            <>
              <button
                type="button"
                className="route-banner-btn-muted"
                onClick={duty.alarm}
                disabled={!duty.audioReady}
              >
                {t("Test Alarm")}
              </button>
              <button type="button" className="route-banner-btn-end" onClick={duty.stop}>
                {t("End")}
              </button>
            </>
          ) : (
            <button type="button" className="route-banner-btn" onClick={() => void duty.start()}>
              {t("Start Shift")}
            </button>
          )}
        </div>
        {duty.onDuty && (
          <p className="route-shift-note">
            {t("Screen stays awake and an alarm sounds if a child needs attention.")}
          </p>
        )}
        {duty.error && <p className="state-box state-error">{duty.error}</p>}
      </>
    );
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <div className="check-top-left">
          <strong>{t("Shift")}</strong>
          <StatusBadge tone={duty.onDuty ? 'pass' : 'idle'}>
            {duty.onDuty ? t('On Shift') : t('Off Shift')}
          </StatusBadge>
        </div>
        {duty.onDuty ? (
          <div className="session-actions">
            <Button size="compact" variant="secondary" onClick={duty.alarm} disabled={!duty.audioReady}>
              {t("Test Alarm")}
            </Button>
            <Button size="compact" variant="danger" onClick={duty.stop}>
              {t("End")}
            </Button>
          </div>
        ) : (
          <Button size="action" variant="primary" onClick={() => void duty.start()}>
            {t("Start Shift")}
          </Button>
        )}
      </div>
      {duty.onDuty && (
        <p className="muted">
          {t("Keep this page open. The screen stays on and an alarm sounds if a child needs attention.")}
        </p>
      )}
      {duty.error && <p className="state-box state-error">{duty.error}</p>}
    </div>
  );
}
