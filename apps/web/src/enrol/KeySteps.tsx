import { useEffect, useState } from 'react';
import { fingerprint } from '../device/session.js';
import { useAppMode } from '../ui/mode.js';
import { DetailHelp, Button, StatusBadge } from '../ui/primitives.js';
import { PinField } from './PinField.js';

export function CreateKeyStep({ disabled, onCreate }: { disabled: boolean; onCreate: (pin: string) => void }) {
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const tooShort = pin.length < 6;
  const mismatch = pin2.length > 0 && pin !== pin2;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>1. Set A PIN</strong>
        <StatusBadge tone="idle">Not Set</StatusBadge>
      </div>
      <p className="muted">Choose a 6 to 12 digit PIN. You will enter it to confirm handovers on this phone.</p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Confirm PIN" value={pin2} onChange={setPin2} autoComplete="new-password" />
      {mismatch && <p className="state-box state-error">PINs do not match.</p>}
      <Button
        size="full"
        variant="primary"
        disabled={disabled || tooShort || pin !== pin2}
        onClick={() => onCreate(pin)}
      >
        Set PIN
      </Button>
    </div>
  );
}

export function useSecondsUntil(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function KeyStatusStep({
  publicKey,
  createdAt,
  unlocked,
  disabled,
  lockedUntil,
  onUnlock,
  onLock,
}: {
  publicKey: string;
  createdAt: number;
  unlocked: boolean;
  disabled: boolean;
  lockedUntil: number;
  onUnlock: (pin: string) => void;
  onLock: () => void;
}) {
  const { isDev } = useAppMode();
  const [pin, setPin] = useState('');
  const waitSeconds = useSecondsUntil(lockedUntil);

  return (
    <div className="check-row">
      <div className="check-top">
        <div className="inline-heading">
          <strong>1. Phone Lock</strong>
          <DetailHelp label="Phone Lock">
            Unlock with your PIN before you confirm handovers. Lock it when you are done.
            {isDev ? <> · Key <code>{fingerprint(publicKey)}</code> · Created {new Date(createdAt).toLocaleString()}</> : ''}
          </DetailHelp>
        </div>
        <StatusBadge tone={unlocked ? 'pass' : 'idle'}>{unlocked ? 'Unlocked' : 'Locked'}</StatusBadge>
      </div>
      {unlocked ? (
        <Button size="action" variant="secondary" onClick={onLock}>
          Lock
        </Button>
      ) : (
        <div className="check-list">
          <PinField label="Enter PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {waitSeconds > 0 && (
            <p className="state-box state-error">Too many wrong PINs. Wait {waitSeconds} seconds.</p>
          )}
          <Button
            size="full"
            variant="primary"
            disabled={disabled || pin.length < 6 || waitSeconds > 0}
            onClick={() => {
              onUnlock(pin);
              setPin('');
            }}
          >
            Unlock
          </Button>
        </div>
      )}
    </div>
  );
}
