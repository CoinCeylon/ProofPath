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
        <strong>1. Create Device Key</strong>
        <StatusBadge tone="idle">No Key</StatusBadge>
      </div>
      <p className="muted">Choose a 6–12 digit PIN to protect signing on this phone.</p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Confirm PIN" value={pin2} onChange={setPin2} autoComplete="new-password" />
      {mismatch && <p className="state-box state-error">PINs do not match.</p>}
      <Button
        size="full"
        variant="primary"
        disabled={disabled || tooShort || pin !== pin2}
        onClick={() => onCreate(pin)}
      >
        Create Signing Key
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
        <strong>1. Signing Key</strong>
        <StatusBadge tone={unlocked ? 'pass' : 'idle'}>{unlocked ? 'Unlocked' : 'Locked'}</StatusBadge>
      </div>
      <DetailHelp label="Signing Key Details">
        Key <code>{fingerprint(publicKey)}</code>
        {isDev ? ` · Created ${new Date(createdAt).toLocaleString()}` : ''}
      </DetailHelp>
      {unlocked ? (
        <Button size="action" variant="secondary" onClick={onLock}>
          Lock Key
        </Button>
      ) : (
        <div className="check-list">
          <PinField label="Enter PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {waitSeconds > 0 && (
            <p className="state-box state-error">Too many wrong PINs. Wait {waitSeconds}s.</p>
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
            Unlock Key
          </Button>
        </div>
      )}
    </div>
  );
}
