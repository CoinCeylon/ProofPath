import { useText } from '../ui/language.js';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

// Draws a handover code. Payloads are base45 text, which QR alphanumeric mode
// stores compactly; medium error correction survives a glare or a scratched
// screen without making the code too dense to scan from another phone.

export function QrCode({ text, label, reveal = false }: { text: string; label: string; reveal?: boolean }) {
  const t = useText();
  const box = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 })
      .then((s) => live && (setSvg(s), setError(null)))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [text]);

  useEffect(() => {
    if (reveal && svg) box.current?.scrollIntoView({ block: 'nearest' });
  }, [reveal, svg]);

  if (error) return <p className="state-box state-error">{t("Could not draw the code:")} {t(error)}</p>;
  if (!svg) return <p className="muted">{t("Drawing code…")}</p>;
  return (
    <div ref={box} className="qr-box" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />
  );
}
