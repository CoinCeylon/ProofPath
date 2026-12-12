import { useText } from '../ui/language.js';
import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Button } from '../ui/primitives.js';

// Reads QR codes from the rear camera. Uses the browser's BarcodeDetector
// where it exists (Chrome on Android) and falls back to jsQR on canvas frames
// elsewhere (desktop Chrome, Safari). Keeps scanning until `onScan` returns
// true, so a stray code (or a stale one) doesn't end the scan.

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = (new (opts: { formats: string[] }) => BarcodeDetectorLike) & {
  getSupportedFormats?: () => Promise<string[]>;
};

async function nativeDetector(): Promise<BarcodeDetectorLike | null> {
  const Ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const formats = (await Ctor.getSupportedFormats?.()) ?? [];
    return formats.includes('qr_code') ? new Ctor({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

const MAX_SCAN_WIDTH = 720;
const SCAN_INTERVAL_MS = 120;

interface Props {
  /** Return true to accept the code and stop scanning. */
  onScan: (text: string) => boolean;
  onCancel: () => void;
  prompt: string;
}

export function QrScanner({ onScan, onCancel, prompt }: Props) {
  const t = useText();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const [status, setStatus] = useState('Starting camera…');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    async function start() {
      try {
        if (!window.isSecureContext) {
          throw new Error(`The camera is blocked because ${location.origin} is not a secure origin. Open the app over HTTPS or as localhost.`);
        }
        if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('This browser has no camera access'));
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped) return;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = await nativeDetector();
        setStatus(detector ? 'Point the camera at the code' : 'Point the camera at the code (software decoder)');
        loop(video, detector);
      } catch (e: unknown) {
        setFailed(true);
        setStatus(e instanceof Error ? e.message : String(e));
      }
    }

    async function readFrame(video: HTMLVideoElement, detector: BarcodeDetectorLike | null): Promise<string | null> {
      if (video.readyState < 2 || video.videoWidth === 0) return null;
      if (detector) {
        const found = await detector.detect(video);
        return found[0]?.rawValue ?? null;
      }
      if (!ctx) return null;
      const scale = Math.min(1, MAX_SCAN_WIDTH / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
    }

    function loop(video: HTMLVideoElement, detector: BarcodeDetectorLike | null) {
      timer = window.setTimeout(async () => {
        if (stopped) return;
        try {
          const text = await readFrame(video, detector);
          if (text && onScanRef.current(text)) return;
        } catch {
          // A frame that fails to decode is normal; keep going.
        }
        loop(video, detector);
      }, SCAN_INTERVAL_MS);
    }

    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="scanner">
      <p>
        <strong>{prompt}</strong>
      </p>
      <video ref={videoRef} className="camera-preview" playsInline muted />
      <p className={failed ? 'state-box state-error' : 'muted'}>{t(status)}</p>
      <Button size="action" variant="secondary" onClick={onCancel}>
        {t("Cancel Scan")}
      </Button>
    </div>
  );
}
