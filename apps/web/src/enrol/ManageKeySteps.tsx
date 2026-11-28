import { useState } from 'react';
import type { Actor } from '../api.js';
import { fingerprint } from '../device/session.js';
import { PinField } from './PinField.js';

// Steps 3 and 4 of device setup: change the PIN (same key), or replace the
// key entirely (forgotten PIN, or the key may have been copied).

export function ChangePinStep({ disabled, onChange }: { disabled: boolean; onChange: (current: string, next: string) => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');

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
      <PinField label="Type the new PIN again" value={next2} onChange={setNext2} autoComplete="new-password" />
      {next2.length > 0 && next !== next2 && <p className="state-box state-error">The new PINs do not match.</p>}
      <div className="trip-actions">
        <button
          type="button"
          disabled={disabled || current.length < 6 || next.length < 6 || next !== next2}
          onClick={() => {
            onChange(current, next);
            setCurrent('');
            setNext('');
            setNext2('');
            setOpen(false);
          }}
        >
          Save new PIN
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
  disabled,
  onReplace,
  onOpenIssuer,
}: {
  actor: Actor | null;
  oldKey: string;
  disabled: boolean;
  onReplace: (pin: string) => void;
  onOpenIssuer: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');

  if (!open) {
    return (
      <div className="check-row">
        <div className="check-top">
          <strong>4. Replace this key</strong>
          <button type="button" onClick={() => setOpen(true)}>
            Replace key…
          </button>
        </div>
        <p className="muted">Use this if you forgot the PIN or think the key was copied.</p>
      </div>
    );
  }

  return (
    <div className="check-row">
      <strong>4. Replace this key</strong>
      <p className="state-box state-error">
        The current key <code>{fingerprint(oldKey)}</code> is deleted from this phone and can never sign again.
        {actor ? ' The new key is registered to your account in its place.' : ' Sign in first so the new key can be registered.'}
      </p>
      <label>
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand the old
        key stops working
      </label>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Type the new PIN again" value={pin2} onChange={setPin2} autoComplete="new-password" />
      <div className="trip-actions">
        <button
          type="button"
          disabled={disabled || !understood || pin.length < 6 || pin !== pin2}
          onClick={() => {
            onReplace(pin);
            setOpen(false);
            setUnderstood(false);
            setPin('');
            setPin2('');
          }}
        >
          Delete old key and create a new one
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      <p className="muted">
        Drivers and gate staff: afterwards, your issuer must revoke the old key and issue a credential for the new one.{' '}
        <button type="button" onClick={onOpenIssuer}>
          Open issuer controls
        </button>
      </p>
    </div>
  );
}