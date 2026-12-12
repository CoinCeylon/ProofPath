import { useText } from './ui/language.js';
import { useEffect, useRef, useState } from 'react';
import { generateKeyPair, sign, utf8, verify } from '@proofpath/protocol';
import { fetchStagingConfig, type StagingStatus } from './api.js';
import { runDeviceSignerCheck } from './device/vectorCheck.js';
import { AppIcon, type IconName } from './ui/icons.js';
import { Button, DetailHelp } from './ui/primitives.js';

type CheckStatus = 'idle' | 'running' | 'pass' | 'fail';

interface CheckResult {
  status: CheckStatus;
  detail: string;
}

const INITIAL: CheckResult = { status: 'idle', detail: 'Not tested yet' };

export function PhoneChecks() {
  const t = useText();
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

  const mounted = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    mounted.current = true;
    fetchStagingConfig()
      .then(setStaging)
      .catch(() => setStaging(null));

    return () => {
      mounted.current = false;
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
    setCamera({ status: 'running', detail: t('Requesting camera permission…') });
    stopCamera();
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('mediaDevices.getUserMedia unavailable (HTTPS required on phones)');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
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
    setCryptoCheck({ status: 'running', detail: t('Testing signing…') });
    try {
      if (!window.crypto?.subtle) {
        throw new Error('crypto.subtle unavailable (HTTPS or localhost required)');
      }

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
        nativeEd = 'fallback active';
      }

      const protoPair = generateKeyPair();
      const payload = utf8('proofpath-capability-check');
      const protoSig = sign('proofpath/device-check/v1', payload, protoPair.secretKey);
      const protoOk = verify('proofpath/device-check/v1', payload, protoSig, protoPair.publicKey);

      if (!ecOk || !protoOk) {
        throw new Error('Signature verification returned false');
      }

      setCryptoCheck({
        status: 'pass',
        detail: `ECDSA OK · Native Ed25519: ${nativeEd} · Protocol Ed25519 OK`,
      });
    } catch (e: unknown) {
      setCryptoCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testDeviceSigner() {
    setSignerCheck({ status: 'running', detail: 'Checking signature vector and PIN storage…' });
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
        detail: `Registered (${state})`,
      });
    } catch (e: unknown) {
      setSwCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testPush() {
    setPushCheck({ status: 'running', detail: t('Checking push support…') });
    try {
      if (!('Notification' in window) || !('PushManager' in window)) {
        throw new Error('Push unsupported (on iPhone, install to Home Screen first)');
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        throw new Error(`Notification permission: ${perm}`);
      }
      const vapidNote = staging?.pushConfigured ? 'VAPID ready' : 'VAPID not configured';
      setPushCheck({
        status: 'pass',
        detail: `Permission granted · ${vapidNote}`,
      });
    } catch (e: unknown) {
      setPushCheck({
        status: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function testAudio() {
    setAudioCheck({ status: 'running', detail: t('Playing alarm beep…') });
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
        detail: 'Played 880 Hz test tone',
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
        throw new Error('Screen Wake Lock API not supported');
      }
      const sentinel = await navigator.wakeLock.request('screen');
      if (!mounted.current) {
        await sentinel.release();
        return;
      }
      wakeRef.current = sentinel;
      setWakeActive(true);
      sentinel.addEventListener('release', () => {
        setWakeActive(false);
        setWakeCheck({ status: 'pass', detail: 'Wake lock acquired and released' });
      });
      setWakeCheck({
        status: 'pass',
        detail: 'Screen Wake Lock active',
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
    <section className="card checks-page">
      <div className="trip-header">
        <h2>{t("Phone Checks")}</h2>
        <DetailHelp label={t("About Phone Checks")}>
          <p>{t("Run the first four checks on every phone. Drivers and gate staff should also run the duty phone checks.")}</p>
        </DetailHelp>
      </div>
      <div className="check-groups">
        <section className="check-group">
          <h3>{t("All Phones")}</h3>
          <div className="diagnostics">
            <CheckRow
              title="Camera"
              icon="camera"
              description={t("Opens a local preview to check QR scanning. Stop the camera when finished.")}
              result={camera}
              actionLabel={cameraActive ? t('Stop Camera') : t('Test Camera')}
              onAction={cameraActive ? () => {
                stopCamera();
                setCamera({ status: 'pass', detail: t('Camera test completed. The camera is off.') });
              } : () => void testCamera()}
              activeLabel={cameraActive ? 'Camera On' : undefined}
            >
              {cameraActive && (
                <video ref={videoRef} autoPlay playsInline muted className="camera-preview" />
              )}
            </CheckRow>

            <CheckRow
              title="Signing"
              icon="signing"
              description={t("Checks whether this browser can sign and verify handover data.")}
              result={cryptoCheck}
              actionLabel={t("Test Signing")}
              onAction={() => void testWebCrypto()}
            />

            <CheckRow
              title="Device Key"
              icon="issuer"
              description={t("Checks the signing key against a known result and tests PIN-protected storage.")}
              result={signerCheck}
              actionLabel={t("Test Key")}
              onAction={() => void testDeviceSigner()}
            />

            <CheckRow
              title="Offline Support"
              icon="offline"
              description={t("Registers the service worker so the app can open offline.")}
              result={swCheck}
              actionLabel={t("Register")}
              onAction={() => void testServiceWorker()}
            />
          </div>
        </section>
        <section className="check-group">
          <h3>{t("Duty Phones")}</h3>
          <div className="diagnostics">
            <CheckRow
              title="Push Alerts"
              icon="alerts"
              description={t("Checks notification permission and push support on this phone.")}
              result={pushCheck}
              actionLabel={t("Test Push")}
              onAction={() => void testPush()}
            />

            <CheckRow
              title="Audio Alarm"
              icon="audio"
              description={t("Plays a short test tone through this device.")}
              result={audioCheck}
              actionLabel={t("Play Beep")}
              onAction={() => void testAudio()}
            />

            <CheckRow
              title="Screen Wake Lock"
              icon="wake"
              description={t("Checks whether this phone can keep its screen on during duty.")}
              result={wakeCheck}
              activeLabel={wakeActive ? 'Screen Held On' : undefined}
              actionLabel={wakeActive ? t('Release Lock') : t('Hold Wake Lock')}
              onAction={wakeActive ? () => void releaseWakeLock() : () => void testWakeLock()}
            />
          </div>
        </section>
      </div>

      {staging && (
        <div className="staging-box inline-heading">
          <h3>Staging Server{staging.blockers.length > 0 && ` · ${staging.blockers.length} Pending`}</h3>
          <DetailHelp label={t("Staging Server Details")}>
            <p className="muted">
              HTTPS ready: <strong>{staging.httpsReady ? t('Yes') : t('No')}</strong> · Push configured:{' '}
              <strong>{staging.pushConfigured ? t('Yes') : t('No')}</strong> · SMS mode:{' '}
              <strong>{staging.smsMode}</strong>
            </p>
            {staging.blockers.length > 0 && (
              <ul className="blocker-list">
                {staging.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
          </DetailHelp>
        </div>
      )}
    </section>
  );
}

interface CheckRowProps {
  title: string;
  icon: IconName;
  description: string;
  result: CheckResult;
  actionLabel: string;
  activeLabel?: string | undefined;
  onAction: () => void;
  children?: React.ReactNode;
}

const statusLabels: Record<CheckStatus, string> = {
  idle: 'Untested', running: 'Checking…', pass: 'Passed', fail: 'Failed',
};

const statusIcons: Partial<Record<CheckStatus, IconName>> = { pass: 'check', fail: 'close' };

function CheckRow({ title, icon, description, result, actionLabel, activeLabel, onAction, children }: CheckRowProps) {
  const t = useText();
  return (
    <div className="diag-row">
      <span className={`diag-status result-${result.status}`} title={t(statusLabels[result.status])}>
        <AppIcon name={statusIcons[result.status] ?? icon} size={20} />
      </span>
      <div className="diag-info">
        <strong>{title}</strong>
        <span className={activeLabel ? `check-result result-${result.status}` : 'sr-only'} role="status">
          {activeLabel ?? t(statusLabels[result.status])}
        </span>
      </div>
      <DetailHelp label={t`${title} Details`}>
        <p>{description}</p>
        {result.status !== 'idle' && <p>{result.detail}</p>}
      </DetailHelp>
      <Button size="action" variant="primary" onClick={onAction} disabled={result.status === 'running'}>
        {actionLabel}
      </Button>
      {children && <div className="diag-extra">{children}</div>}
    </div>
  );
}
