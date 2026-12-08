import { useEffect, useRef, useState } from 'react';
import { generateKeyPair, sign, utf8, verify } from '@proofpath/protocol';
import { fetchStagingConfig, type StagingStatus } from './api.js';
import { runDeviceSignerCheck } from './device/vectorCheck.js';

type CheckStatus = 'idle' | 'running' | 'pass' | 'fail';

interface CheckResult {
  status: CheckStatus;
  detail: string;
}


const INITIAL: CheckResult = { status: 'idle', detail: 'Not tested yet' };

export function PhoneChecks() {
  const [camera, setCamera] = useState<CheckResult>(INITIAL);
  const [cryptoCheck, setCryptoCheck] = useState<CheckResult>(INITIAL);
  const [signerCheck, setSignerCheck] = useState<CheckResult>(INITIAL);
  const [swCheck, setSwCheck] = useState<CheckResult>(INITIAL);
  const [pushCheck, setPushCheck] = useState<CheckResult>(INITIAL);
  const [audioCheck, setAudioCheck] = useState<CheckResult>(INITIAL);
  const [wakeCheck, setWakeCheck] = useState<CheckResult>(INITIAL);
  const [staging, setStaging] = useState<StagingStatus | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [wakeActive, setWakeActive] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    fetchStagingConfig()
      .then(setStaging)
      .catch(() => setStaging(null));

    return () => {
      stopCamera();
      void releaseWakeLock();
    };
  }, []);

  useEffect(() => {
  if (cameraActive && videoRef.current && streamRef.current) {
    videoRef.current.srcObject = streamRef.current;
  }
}, [cameraActive]);

  function stopCamera() {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }

  async function testCamera() {
    setCamera({ status: 'running', detail: 'Requesting camera permission…' });
    stopCamera();
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('mediaDevices.getUserMedia unavailable (HTTPS required on phones)');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      const track = stream.getVideoTracks()[0];
      setCamera({
        status: 'pass',
        detail: `Camera active (${track?.label || 'rear/default camera'})`,
      });
    } catch (e: unknown) {
      setCamera({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testWebCrypto() {
    setCryptoCheck({ status: 'running', detail: 'Testing signing…' });
    try {
      if (!window.crypto?.subtle) {
        throw new Error('crypto.subtle unavailable (HTTPS or localhost required)');
      }

      // 1. Standard WebCrypto ECDSA P-256 test
      const data = new Uint8Array([80, 114, 111, 111, 102, 80, 97, 116, 104]);
      const ecPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign', 'verify'],
      );
      const ecSig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        ecPair.privateKey,
        data,
      );
      const ecOk = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        ecPair.publicKey,
        ecSig,
        data,
      );

      // 2. Native WebCrypto Ed25519 probe (optional depending on browser version)
      let nativeEd = 'not supported';
      try {
        const edKey = await crypto.subtle.generateKey(
          { name: 'Ed25519' } as AlgorithmIdentifier,
          false,
          ['sign', 'verify'],
        );
        if ('privateKey' in edKey && 'publicKey' in edKey) {
          const edSig = await crypto.subtle.sign('Ed25519', edKey.privateKey, data);
          const edOk = await crypto.subtle.verify('Ed25519', edKey.publicKey, edSig, data);
          nativeEd = edOk ? 'supported' : 'verify failed';
        }
      } catch {
        nativeEd = 'not supported (using @proofpath/protocol fallback)';
      }

      // 3. Shared @proofpath/protocol Ed25519 test
      const protoPair = generateKeyPair();
      const payload = utf8('proofpath-capability-check');
      const protoSig = sign('proofpath/device-check/v1', payload, protoPair.secretKey);
      const protoOk = verify('proofpath/device-check/v1', payload, protoSig, protoPair.publicKey);

      if (!ecOk || !protoOk) {
        throw new Error('Signature verification returned false');
      }

      setCryptoCheck({
        status: 'pass',
        detail: `WebCrypto ECDSA OK · Native Ed25519: ${nativeEd} · Protocol Ed25519 OK`,
      });
    } catch (e: unknown) {
      setCryptoCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testDeviceSigner() {
    setSignerCheck({ status: 'running', detail: 'Checking the shared signature vector and PIN-locked key storage…' });
    try {
      setSignerCheck({ status: 'pass', detail: await runDeviceSignerCheck() });
    } catch (e: unknown) {
      setSignerCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testServiceWorker() {
    setSwCheck({ status: 'running', detail: 'Registering /sw.js…' });
    try {
      if (!('serviceWorker' in navigator)) {
        throw new Error('Service Worker not supported in this browser');
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      const state = reg.active?.state ?? reg.waiting?.state ?? reg.installing?.state ?? 'registered';
      setSwCheck({
        status: 'pass',
        detail: `Registered (${state}) · scope: ${reg.scope}`,
      });
    } catch (e: unknown) {
      setSwCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testPush() {
    setPushCheck({ status: 'running', detail: 'Checking push & notification support…' });
    try {
      if (!('Notification' in window) || !('PushManager' in window)) {
        throw new Error('Notifications or PushManager unsupported (on iPhone, install to Home Screen first)');
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        throw new Error(`Notification permission: ${perm}`);
      }
      const vapidNote = staging?.pushConfigured
        ? 'server VAPID configured'
        : 'server VAPID keys not configured yet';
      setPushCheck({
        status: 'pass',
        detail: `Permission granted · PushManager available · ${vapidNote}`,
      });
    } catch (e: unknown) {
      setPushCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testAudio() {
    setAudioCheck({ status: 'running', detail: 'Playing alarm test beep…' });
    try {
      type AudioContextCtor = typeof AudioContext;
      const Ctor: AudioContextCtor | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
      if (!Ctor) {
        throw new Error('Web Audio API not supported');
      }
      const ctx = new Ctor();
      await ctx.resume();

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
      window.setTimeout(() => void ctx.close(), 500);

      setAudioCheck({
        status: 'pass',
        detail: 'Played 880 Hz test alarm tone (confirm you heard a beep)',
      });
    } catch (e: unknown) {
      setAudioCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testWakeLock() {
    setWakeCheck({ status: 'running', detail: 'Requesting Screen Wake Lock…' });
    try {
       if (!('wakeLock' in navigator)) {
     throw new Error('Screen Wake Lock API not supported in this browser');
   }
   const sentinel = await navigator.wakeLock.request('screen');
      wakeRef.current = sentinel;
      setWakeActive(true);
      sentinel.addEventListener('release', () => {
        setWakeActive(false);
        setWakeCheck({ status: 'pass', detail: 'Wake lock was acquired and later released' });
      });
      setWakeCheck({
        status: 'pass',
        detail: 'Screen Wake Lock ACTIVE (screen will stay awake on duty)',
      });
    } catch (e: unknown) {
      setWakeCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function releaseWakeLock() {
    if (wakeRef.current && !wakeRef.current.released) {
      await wakeRef.current.release();
    }
    wakeRef.current = null;
    setWakeActive(false);
  }

  return (
    <section className="card">
      <h2>Phone Capability Checks</h2>
      <p className="muted">
        Run the first 4 checks on <strong>both phones</strong>. Run the Duty Phone checks on the
        driver / gate staff phone.
      </p>

      <div className="check-list">
        <CheckRow
          title="1. Camera (QR Scanning)"
          result={camera}
          actionLabel={cameraActive ? 'Stop Camera' : 'Test Camera'}
          onAction={cameraActive ? stopCamera : () => void testCamera()}
        >
          {cameraActive && (
            <video ref={videoRef} autoPlay playsInline muted className="camera-preview" />
          )}
        </CheckRow>

        <CheckRow
          title="2. WebCrypto & Protocol Signing"
          result={cryptoCheck}
          actionLabel="Test Signing"
          onAction={() => void testWebCrypto()}
        />

        <CheckRow
          title="3. Device Key & Signature Vector"
          result={signerCheck}
          actionLabel="Test Device Key"
          onAction={() => void testDeviceSigner()}
        />

        <CheckRow
          title="4. Service Worker Registration"
          result={swCheck}
          actionLabel="Register SW"
          onAction={() => void testServiceWorker()}
        />
      </div>

      <h3>Duty Phone Checks (Driver / Gate Staff)</h3>
      <div className="check-list">
        <CheckRow
          title="5. Web Push Notifications"
          result={pushCheck}
          actionLabel="Test Push"
          onAction={() => void testPush()}
        />

        <CheckRow
          title="6. In-App Audio Alarm"
          result={audioCheck}
          actionLabel="Play Beep"
          onAction={() => void testAudio()}
        />

        <CheckRow
          title="7. Screen Wake Lock"
          result={wakeCheck}
          actionLabel={wakeActive ? 'Release Lock' : 'Hold Wake Lock'}
          onAction={wakeActive ? () => void releaseWakeLock() : () => void testWakeLock()}
        />
      </div>

      {staging && (
        <div className="staging-box">
          <h3>Staging Server Status</h3>
          <p className="muted">
            HTTPS ready: <strong>{staging.httpsReady ? 'Yes' : 'No'}</strong> · Push configured:{' '}
            <strong>{staging.pushConfigured ? 'Yes' : 'No'}</strong> · SMS mode:{' '}
            <strong>{staging.smsMode}</strong>
          </p>
          {staging.blockers.length > 0 && (
            <ul className="blocker-list">
              {staging.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

interface CheckRowProps {
  title: string;
  result: CheckResult;
  actionLabel: string;
  onAction: () => void;
  children?: React.ReactNode;
}

function CheckRow({ title, result, actionLabel, onAction, children }: CheckRowProps) {
  return (
    <div className="check-row">
      <div className="check-top">
        <div>
          <strong>{title}</strong>
          <span className={`badge badge-${result.status}`}>{result.status.toUpperCase()}</span>
        </div>
        <button type="button" onClick={onAction} disabled={result.status === 'running'}>
          {actionLabel}
        </button>
      </div>
      <p className="muted">{result.detail}</p>
      {children}
    </div>
  );
}