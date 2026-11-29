import { useCallback, useEffect, useRef, useState } from 'react';

// "On duty" mode for the driver's phone (and later the gate phone):
//   - keeps the screen awake (Screen Wake Lock), and takes the lock again
//     whenever the app comes back to the foreground, because browsers drop it
//     when the screen turns off or the app is hidden;
//   - unlocks sound with the tap that starts duty (browsers only allow audio
//     after a tap), plays a short test chime, and offers alarm() for alerts.

type AudioContextCtor = typeof AudioContext;

export type WakeState = 'off' | 'active' | 'unsupported' | 'failed';

export interface Duty {
  onDuty: boolean;
  wake: WakeState;
  audioReady: boolean;
  error: string | null;
  /** Call from a button tap. */
  start: () => Promise<void>;
  stop: () => void;
  /** A short two-tone alarm. Works only after start(). */
  alarm: () => void;
}

function tone(ctx: AudioContext, freq: number, startAt: number, length: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, startAt);
  gain.gain.setValueAtTime(0.3, startAt);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + length);
}

export function useDuty(): Duty {
  const [onDuty, setOnDuty] = useState(false);
  const [wake, setWake] = useState<WakeState>('off');
  const [audioReady, setAudioReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const lockRef = useRef<WakeLockSentinel | null>(null);
  const onDutyRef = useRef(false);

  const takeWakeLock = useCallback(async () => {
    if (!('wakeLock' in navigator)) {
      setWake('unsupported');
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      lockRef.current = sentinel;
      setWake('active');
      sentinel.addEventListener('release', () => {
        if (lockRef.current === sentinel) setWake(onDutyRef.current ? 'failed' : 'off');
      });
    } catch (e) {
      setWake('failed');
      setError(`Could not keep the screen awake: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  const alarm = useCallback(() => {
    const ctx = audioRef.current;
    if (!ctx) return;
    const t = ctx.currentTime;
    tone(ctx, 880, t, 0.25);
    tone(ctx, 660, t + 0.3, 0.25);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    onDutyRef.current = true;
    setOnDuty(true);
    try {
      const Ctor: AudioContextCtor | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
      if (!Ctor) throw new Error('this browser has no Web Audio');
      audioRef.current ??= new Ctor();
      await audioRef.current.resume();
      setAudioReady(true);
      tone(audioRef.current, 880, audioRef.current.currentTime, 0.2);
    } catch (e) {
      setAudioReady(false);
      setError(`Sound is not available: ${e instanceof Error ? e.message : String(e)}`);
    }
    await takeWakeLock();
  }, [takeWakeLock]);

  const stop = useCallback(() => {
    onDutyRef.current = false;
    setOnDuty(false);
    const sentinel = lockRef.current;
    lockRef.current = null;
    void sentinel?.release().catch(() => undefined);
    setWake('off');
    void audioRef.current?.close().catch(() => undefined);
    audioRef.current = null;
    setAudioReady(false);
  }, []);

  // Browsers drop the wake lock when the app is hidden; take it again on return.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && onDutyRef.current) void takeWakeLock();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [takeWakeLock]);

  // Leaving the page ends duty.
  useEffect(() => () => stop(), [stop]);

  return { onDuty, wake, audioReady, error, start, stop, alarm };
}