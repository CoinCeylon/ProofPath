import { useState } from 'react';
import type { Actor } from '../api.js';
import { fingerprint } from '../device/session.js';
import { Button, StatusBadge } from '../ui/primitives.js';
import { useSecondsUntil } from './KeySteps.js';
import { PinField } from './PinField.js';
import { useAppMode } from '../ui/mode.js';

export function ChangePinStep({
  disabled,
  lockedUntil,
  onChange,
}: {
  disabled: boolean;
  lockedUntil: number;
  onChange: (current: string, next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const waitSeconds = useSecondsUntil(lockedUntil);

  if (!open) {
    return (
      <div className="diag-row">
        <div className="diag-info">
          <span className="diag-title">3. Change PIN</span>
          <span className="muted">Pick a new PIN for this phone.</span>
        </div>
        <Button size="action" variant="secondary" onClick={() => setOpen(true)}>
          Change PIN
        </Button>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>3. Change PIN</strong>
      <PinField label="Current PIN" value={current} onChange={setCurrent} autoComplete="current-password" />
      <PinField label="New PIN" value={next} onChange={setNext} autoComplete="new-password" />
      <PinField label="Confirm New PIN" value={next2} onChange={setNext2} autoComplete="new-password" />
      {next2.length > 0 && next !== next2 && <p className="state-box state-error">New PINs do not match.</p>}
      {waitSeconds > 0 && <p className="state-box state-error">Too many wrong PINs. Wait {waitSeconds}s.</p>}
      <div className="btn-grid-2">
        <Button
          size="grid"
          variant="primary"
          disabled={disabled || waitSeconds > 0 || current.length < 6 || next.length < 6 || next !== next2}
          onClick={() => {
            onChange(current, next);
            setCurrent('');
            setNext('');
            setNext2('');
            setOpen(false);
          }}
        >
          Save PIN
        </Button>
        <Button size="grid" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function ReplaceKeyStep({
  actor,
  oldKey,
  pendingKey,
  disabled,
  onStart,
  onFinish,
  onCancel,
}: {
  actor: Actor | null;
  oldKey: string;
  pendingKey: string | null;
  disabled: boolean;
  onStart: (newPin: string) => void;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const { isDev } = useAppMode();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');

  if (pendingKey) {
    return (
      <div className="check-row">
        <div className="check-top">
          <strong>4. Start Over</strong>
          <StatusBadge tone="warn">Waiting</StatusBadge>
        </div>
        <p className="muted">
          If you are staff, give this new phone code to your van company or school: <code>{fingerprint(pendingKey)}</code>
        </p>
        {isDev && (
          <>
            <p className="muted">Current: <code>{fingerprint(oldKey)}</code></p>
            <code style={{ wordBreak: 'break-all' }}>{pendingKey}</code>
          </>
        )}
        {!actor && <p className="state-box">Sign in first to finish.</p>}
        <div className="btn-grid-2">
          <Button size="grid" variant="primary" disabled={disabled || !actor} onClick={onFinish}>
            Finish
          </Button>
          <Button size="grid" variant="secondary" disabled={disabled} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="diag-row">
        <div className="diag-info">
          <span className="diag-title">4. Forgot Your PIN?</span>
          <span className="muted">Start over with a new PIN. Use this if you forgot your PIN or lost the phone.</span>
        </div>
        <Button size="action" variant="secondary" onClick={() => setOpen(true)}>
          Start Over
        </Button>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>4. Start Over</strong>
      <p className="muted">
        Choose a new PIN. Your old PIN keeps working until you finish.
      </p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Confirm New PIN" value={pin2} onChange={setPin2} autoComplete="new-password" />
      <div className="btn-grid-2">
        <Button
          size="grid"
          variant="primary"
          disabled={disabled || pin.length < 6 || pin !== pin2}
          onClick={() => {
            onStart(pin);
            setOpen(false);
            setPin('');
            setPin2('');
          }}
        >
          Set New PIN
        </Button>
        <Button size="grid" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
