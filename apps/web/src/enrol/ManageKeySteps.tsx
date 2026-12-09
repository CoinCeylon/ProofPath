import { useState } from 'react';
import type { Actor } from '../api.js';
import { fingerprint } from '../device/session.js';
import { Button, StatusBadge } from '../ui/primitives.js';
import { useSecondsUntil } from './KeySteps.js';
import { PinField } from './PinField.js';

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
          <span className="muted">Keep your current key under a new PIN.</span>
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
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');

  if (pendingKey) {
    return (
      <div className="check-row">
        <div className="check-top">
          <strong>4. Replace Key</strong>
          <StatusBadge tone="warn">Pending Switch</StatusBadge>
        </div>
        <p className="muted">
          Current: <code>{fingerprint(oldKey)}</code> → New: <code>{fingerprint(pendingKey)}</code>
        </p>
        <code style={{ wordBreak: 'break-all' }}>{pendingKey}</code>
        {!actor && <p className="state-box">Sign in first to finish switching.</p>}
        <div className="btn-grid-2">
          <Button size="grid" variant="primary" disabled={disabled || !actor} onClick={onFinish}>
            Switch to New Key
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
          <span className="diag-title">4. Replace Key</span>
          <span className="muted">Use if PIN is forgotten or device was compromised.</span>
        </div>
        <Button size="action" variant="secondary" onClick={() => setOpen(true)}>
          Replace Key
        </Button>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>4. Replace Key</strong>
      <p className="muted">
        Generates a new key under a new PIN. Current key <code>{fingerprint(oldKey)}</code> stays active until switched.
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
          Make New Key
        </Button>
        <Button size="grid" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
