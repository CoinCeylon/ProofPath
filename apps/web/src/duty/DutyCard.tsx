import type { Duty } from './useDuty.js';
import { Button, StatusBadge } from '../ui/primitives.js';

export function DutyCard({ duty }: { duty: Duty }) {
  return (
    <div className="check-row">
      <div className="check-top">
        <div className="check-top-left">
          <strong>Duty Mode</strong>
          <StatusBadge tone={duty.onDuty ? 'pass' : 'idle'}>
            {duty.onDuty ? 'On Duty' : 'Off Duty'}
          </StatusBadge>
        </div>
        {duty.onDuty ? (
          <div className="session-actions">
            <Button size="compact" variant="secondary" onClick={duty.alarm} disabled={!duty.audioReady}>
              Beep
            </Button>
            <Button size="compact" variant="danger" onClick={duty.stop}>
              End
            </Button>
          </div>
        ) : (
          <Button size="action" variant="primary" onClick={() => void duty.start()}>
            Start Duty
          </Button>
        )}
      </div>
      {duty.onDuty && (
        <p className="muted">
          Wake lock: <strong>{duty.wake}</strong> · Alarm: <strong>{duty.audioReady ? 'ready' : 'off'}</strong>
        </p>
      )}
      {duty.error && <p className="state-box state-error">{duty.error}</p>}
    </div>
  );
}
