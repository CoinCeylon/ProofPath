import { useText } from './language.js';
import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Holder, Phase } from '@proofpath/protocol';
import type { ChildPlan } from '../handover/coordinator.js';
import { afterAfternoonBoarding } from '../handover/custodyStage.js';
import { AppIcon } from './icons.js';

export function DetailHelp({ label, children }: { label: string; children: ReactNode }) {
  const t = useText();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="help-button" aria-label={label} title={label}
        aria-haspopup="dialog" onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
        <AppIcon name="help" size={17} />
      </button>
      <dialog ref={dialog} className="detail-dialog" aria-labelledby={titleId}
        onClose={() => setOpen(false)}>
        <div className="trip-header">
          <h2 id={titleId}>{label}</h2>
          <button type="button" className="help-button" aria-label={t("Close Details")} onClick={() => dialog.current?.close()}>
            <AppIcon name="close" size={20} />
          </button>
        </div>
        {open && <div className="dialog-content">{children}</div>}
      </dialog>
    </>
  );
}

export function IconButton({ icon, label, ...props }: {
  icon: 'back' | 'clock' | 'refresh';
  label: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} {...props}>
      <AppIcon name={icon} size={20} />
    </button>
  );
}

export type ButtonVariant = 'primary' | 'secondary' | 'accent' | 'dev' | 'danger' | 'ghost';
export type ButtonSize = 'action' | 'compact' | 'full' | 'grid';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = 'secondary',
  size = 'action',
  className = '',
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`pp-btn pp-btn-${variant} pp-btn-${size} ${className}`.trim()}
      {...rest}
    />
  );
}

export type BadgeTone = 'pass' | 'info' | 'warn' | 'danger' | 'idle' | 'brand';

export function StatusBadge({
  tone = 'idle',
  children,
  className = '',
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return <span className={`pp-badge pp-badge-${tone} ${className}`.trim()}>{children}</span>;
}

export function CollapsiblePanel({
  title,
  subtitle,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle?: string | undefined;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`pp-panel ${open ? 'pp-panel-open' : ''}`}>
      <button
        type="button"
        className="pp-panel-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="pp-panel-title-wrap">
          <strong className="pp-panel-title">{title}</strong>
        </span>
        <span className="pp-panel-right">
          {badge}
          <AppIcon name="chevron" size={16} className="panel-chevron" />
        </span>
      </button>
      {open && (
        <div className="pp-panel-body">
          {subtitle && <p className="muted">{subtitle}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

export function childStatusView(
  child: Pick<ChildPlan, 'currentHolder' | 'lastEventKind' | 'lastReceiptHash' | 'expectedStages'>,
  isDev: boolean,
): { label: string; tone: BadgeTone } {
  if (isDev) {
    const tone: BadgeTone =
      child.currentHolder === 'guardian'
        ? 'pass'
        : child.currentHolder === 'driver'
          ? 'brand'
          : child.currentHolder === 'school'
            ? 'info'
            : 'idle';
    return { label: child.currentHolder, tone };
  }
  if (child.expectedStages.length === 0) {
    return { label: 'Not Riding', tone: 'idle' };
  }
  if (afterAfternoonBoarding(child as ChildPlan)) {
    return { label: 'Ready For Pickup', tone: 'pass' };
  }
  const map: Readonly<Record<Holder, { label: string; tone: BadgeTone }>> = {
    guardian: child.lastReceiptHash ? { label: 'Picked Up', tone: 'pass' } : { label: 'At Home', tone: 'idle' },
    driver: { label: 'On Van', tone: 'brand' },
    school: { label: 'In School', tone: 'info' },
    collector: { label: 'With Collector', tone: 'pass' },
    released: { label: 'Walked Home', tone: 'pass' },
  };
  return map[child.currentHolder];
}

const STEP_META: readonly { phase: Phase; short: string; label: string; icon: 'bus' | 'gate_staff' | 'home' }[] = [
  { phase: 'H1', short: 'Boarded', label: 'Morning Pickup', icon: 'bus' },
  { phase: 'H2', short: 'At School', label: 'School Arrival', icon: 'gate_staff' },
  { phase: 'H3', short: 'Ride Home', label: 'Afternoon Pickup', icon: 'bus' },
  { phase: 'H4', short: 'Home Safe', label: 'Home Drop-Off', icon: 'home' },
];

const NOW_LABELS = ['Not Started', 'On The Van', 'In School', 'On The Way Home', 'Home Safe'];

function progressIndexFor(plans: ChildPlan[]): number {
  let max = -1;
  for (const p of plans) {
    const k = p.lastEventKind;
    if (k === 'H4' || k === 'gate_pickup' || k === 'self_release') max = Math.max(max, 3);
    else if (k === 'H3' || afterAfternoonBoarding(p)) max = Math.max(max, 2);
    else if (k === 'H2' || k === 'direct_dropoff' || p.currentHolder === 'school') max = Math.max(max, 1);
    else if (k === 'H1' || p.currentHolder === 'driver') max = Math.max(max, 0);
  }
  return max;
}

function stepTimeFor(plans: ChildPlan[], phase: Phase): string | null {
  const matches: number[] = [];
  for (const p of plans) {
    for (const w of p.witnessAccounts) {
      const hit =
        w.event === phase ||
        (phase === 'H2' && w.event === 'direct_dropoff') ||
        (phase === 'H4' && (w.event === 'gate_pickup' || w.event === 'self_release'));
      if (hit) {
        const ms = Date.parse(w.capturedAt);
        if (!Number.isNaN(ms)) matches.push(ms);
      }
    }
  }
  if (matches.length === 0) return null;
  const earliest = Math.min(...matches);
  return new Date(earliest).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Sky Track vertical journey spine: shows where the children are right now along the 4-stage day. */
export function CustodyStepper({
  plans,
  activeBody,
}: {
  plans: ChildPlan[];
  activeBody?: ReactNode;
}) {
  const t = useText();
  const doneIdx = progressIndexFor(plans);
  const activeIdx = Math.max(0, Math.min(doneIdx, 3));
  const allDone = doneIdx >= 3;
  const nowLabel = t(NOW_LABELS[doneIdx + 1] ?? 'Not Started');

  return (
    <ol className="sky-spine" aria-label={t("Today's Journey")}>
      {STEP_META.map((step, idx) => {
        const isCurrent = idx === activeIdx;
        const isDone = idx < activeIdx || (allDone && idx === 3);
        const isNext = !allDone && idx === activeIdx + 1;
        const stepTime = stepTimeFor(plans, step.phase);
        const stepClass = isCurrent
          ? allDone
            ? 'sky-step sky-step-complete'
            : 'sky-step sky-step-active'
          : isDone
            ? 'sky-step sky-step-done'
            : isNext
              ? 'sky-step sky-step-next'
              : 'sky-step sky-step-upcoming';

        return (
          <li key={step.phase} className={stepClass} title={t(step.label)}>
            <div className="sky-rail-col" aria-hidden="true">
              <span className="sky-node">
                {isCurrent ? (
                  <AppIcon name={allDone ? 'check' : step.icon} size={19} />
                ) : isDone ? (
                  <AppIcon name="check" size={16} />
                ) : null}
              </span>
              <span className="sky-line" />
            </div>

            <div className="sky-step-content">
              {isCurrent ? (
                <div className="sky-step-panel">
                  <div className="sky-step-panel-head">
                    <div>
                      <span className="sky-now-eyebrow">{t("Right Now")}</span>
                      <div className="sky-now-title" role="status">{nowLabel}</div>
                    </div>
                    {stepTime && (
                      <StatusBadge tone={allDone ? 'pass' : 'info'}>
                        {t(step.short)} · {stepTime}
                      </StatusBadge>
                    )}
                  </div>
                  {activeBody}
                </div>
              ) : (
                <div className="sky-step-row">
                  <span className="sky-step-label">{t(step.short)}</span>
                  {isDone && stepTime && <span className="sky-step-time">{stepTime}</span>}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Crisp 2-step micro-path bar for the two-phone handover flow. */
export function HandoverStepBar({
  step1,
  step2,
  current,
}: {
  step1: string;
  step2: string;
  current: 1 | 2 | 'done';
}) {
  const t = useText();
  return (
    <div className="handover-steps" aria-label={t("Handover steps")}>
      <div className={`handover-step ${current === 1 ? 'handover-step-active' : 'handover-step-done'}`}>
        {current !== 1 && <AppIcon name="check" size={14} />}
        <span>1 · {step1}</span>
      </div>
      <div
        className={`handover-step ${
          current === 2 ? 'handover-step-active' : current === 'done' ? 'handover-step-done' : ''
        }`.trim()}
      >
        {current === 'done' && <AppIcon name="check" size={14} />}
        <span>2 · {step2}</span>
      </div>
    </div>
  );
}

/** Navy countdown bar with live animated Sky progress fill for QR offers. */
export function CountdownStrip({
  secondsLeft,
  totalSeconds = 30,
}: {
  secondsLeft: number;
  totalSeconds?: number;
}) {
  const t = useText();
  const expired = secondsLeft <= 0;
  const pct = Math.max(0, Math.min(100, (secondsLeft / Math.max(1, totalSeconds)) * 100));
  return (
    <div className={`countdown-bar ${expired ? 'countdown-bar-expired' : ''}`.trim()} role="status">
      <div className="countdown-bar-text">
        <span>{expired ? t('Code Expired') : t`${secondsLeft} Second${secondsLeft === 1 ? '' : 's'} Left`}</span>
        <span>{expired ? t('Show A New Code') : t('Live Code')}</span>
      </div>
      <div className="countdown-track" aria-hidden="true">
        <div className="countdown-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Shown when the signing key is locked: a coloured strip with one action, reason behind the ?. */
export function LockCta({ reason, onUnlock }: { reason: string; onUnlock: () => void }) {
  const t = useText();
  return (
    <div className="lock-cta-box">
      <span className="lock-icon"><AppIcon name="lock" size={20} /></span>
      <strong>{t("Enter Your PIN")}</strong>
      <span className="session-actions">
        <DetailHelp label={t("Why Do I Need My PIN?")}>
          <p>{reason}</p>
        </DetailHelp>
        <Button size="action" variant="primary" onClick={onUnlock}>
          Unlock
        </Button>
      </span>
    </div>
  );
}
