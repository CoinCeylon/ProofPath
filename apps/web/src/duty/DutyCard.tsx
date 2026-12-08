import type { Duty } from './useDuty.js';

// The Start duty / End duty card shown on the driver and gate staff pages.

export function DutyCard({ duty }: { duty: Duty }) {
  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Duty</strong>
        <span className={`badge ${duty.onDuty ? 'badge-pass' : 'badge-idle'}`}>{duty.onDuty ? 'On Duty' : 'Off Duty'}</span>
      </div>
      {duty.onDuty ? (
        <>
          <p className="muted">
            Screen awake: <strong>{duty.wake}</strong> · Alarm sound: <strong>{duty.audioReady ? 'ready' : 'off'}</strong>
          </p>
          <div className="trip-actions">
            <button type="button" onClick={duty.alarm} disabled={!duty.audioReady}>
              Test Alarm
            </button>
            <button type="button" onClick={duty.stop}>
              End Duty
            </button>
          </div>
        </>
      ) : (
        <button type="button" onClick={() => void duty.start()}>
          Start Duty
        </button>
      )}
      {duty.error && <p className="state-box state-error">{duty.error}</p>}
    </div>
  );
}