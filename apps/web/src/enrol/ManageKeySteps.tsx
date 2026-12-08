import { useState } from 'react';
import type { Actor } from '../api.js';
import { fingerprint } from '../device/session.js';
import { useSecondsUntil } from './KeySteps.js';
import { PinField } from './PinField.js';

// Steps 3 and 4 of device setup: change the PIN (same key, counted against
// the same wrong-PIN limit as unlock), or replace the key in two stages so
// the old key keeps working until the coordinator accepts the new one.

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
      <div className="check-row">
        <div className="check-top">
          <strong>3. Change PIN</strong>
          <button type="button" onClick={() => setOpen(true)}>
            Change PIN
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>3. Change PIN</strong>
      <PinField label="Current PIN" value={current} onChange={setCurrent} autoComplete="current-password" />
      <PinField label="New PIN" value={next} onChange={setNext} autoComplete="new-password" />
      <PinField label="Type the New PIN Again" value={next2} onChange={setNext2} autoComplete="new-password" />
      {next2.length > 0 && next !== next2 && <p className="state-box state-error">The new PINs do not match.</p>}
      {waitSeconds > 0 && <p className="state-box state-error">Too many wrong PINs. Try again in {waitSeconds}s.</p>}
      <div className="trip-actions">
        <button
          type="button"
          disabled={disabled || waitSeconds > 0 || current.length < 6 || next.length < 6 || next !== next2}
          onClick={() => {
            onChange(current, next);
            setCurrent('');
            setNext('');
            setNext2('');
            setOpen(false);
          }}
        >
          Save New PIN
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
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
  /** The new key waiting to be registered, if a replacement was started. */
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
          <strong>4. Replace This Key</strong>
          <span className="badge badge-running">New Key Waiting</span>
        </div>
        <ul className="phase-list">
          <li>
            Current key <code>{fingerprint(oldKey)}</code> still works until the new key is accepted.
          </li>
          <li>
            New key <code>{fingerprint(pendingKey)}</code>. Drivers and gate staff: ask your van operator or school to
            approve this fingerprint first.
          </li>
          <li>
            Full new key for the issuer: <code style={{ wordBreak: 'break-all' }}>{pendingKey}</code>
          </li>
        </ul>
        {!actor && <p className="state-box">Pick your account above first.</p>}
        <div className="trip-actions">
          <button type="button" disabled={disabled || !actor} onClick={onFinish}>
            Register New Key and Switch
          </button>
          <button type="button" disabled={disabled} onClick={onCancel}>
            Cancel Replacement
          </button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="check-row">
        <div className="check-top">
          <strong>4. Replace This Key</strong>
          <button type="button" onClick={() => setOpen(true)}>
            Replace Key…
          </button>
        </div>
        <p className="muted">Use this if you forgot the PIN or think the key was copied.</p>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>4. Replace This Key</strong>
      <p className="muted">
        A new key is made under a new PIN and kept waiting. Your current key <code>{fingerprint(oldKey)}</code> is only
        deleted after the coordinator accepts the new one.
      </p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Type the New PIN Again" value={pin2} onChange={setPin2} autoComplete="new-password" />
      <div className="trip-actions">
        <button
          type="button"
          disabled={disabled || pin.length < 6 || pin !== pin2}
          onClick={() => {
            onStart(pin);
            setOpen(false);
            setPin('');
            setPin2('');
          }}
        >
          Make New Key
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}