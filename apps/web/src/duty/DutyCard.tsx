import type { Duty } from './useDuty.js';
import { Button, StatusBadge } from '../ui/primitives.js';

export function DutyCard({
  duty,
  variant = 'card',
}: {
  duty: Duty;
  variant?: 'card' | 'banner';
}) {
  if (variant === 'banner') {
    return (
      <>
        <div className="route-banner-actions">
          <span className={`route-shift-pill ${duty.onDuty ? 'route-shift-on' : 'route-shift-off'}`}>
            {duty.onDuty ? 'On Shift' : 'Off Shift'}
          </span>
          {duty.onDuty ? (
            <>
              <button
                type="button"
                className="route-banner-btn-muted"
                onClick={duty.alarm}
                disabled={!duty.audioReady}
              >
                Test Alarm
              </button>
              <button type="button" className="route-banner-btn-end" onClick={duty.stop}>
                End
              </button>
            </>
          ) : (
            <button type="button" className="route-banner-btn" onClick={() => void duty.start()}>
              Start Shift
            </button>
          )}
        </div>
        {duty.onDuty && (
          <p className="route-shift-note">
            Screen stays awake and an alarm sounds if a child needs attention.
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
          <strong>Shift</strong>
          <StatusBadge tone={duty.onDuty ? 'pass' : 'idle'}>
            {duty.onDuty ? 'On Shift' : 'Off Shift'}
          </StatusBadge>
        </div>
        {duty.onDuty ? (
          <div className="session-actions">
            <Button size="compact" variant="secondary" onClick={duty.alarm} disabled={!duty.audioReady}>
              Test Alarm
            </Button>
            <Button size="compact" variant="danger" onClick={duty.stop}>
              End
            </Button>
          </div>
        ) : (
          <Button size="action" variant="primary" onClick={() => void duty.start()}>
            Start Shift
          </Button>
        )}
      </div>
      {duty.onDuty && (
        <p className="muted">
          Keep this page open. The screen stays on and an alarm sounds if a child needs attention.
        </p>
      )}
      {duty.error && <p className="state-box state-error">{duty.error}</p>}
    </div>
  );
}
