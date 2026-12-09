import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Holder, Phase } from '@proofpath/protocol';
import type { ChildPlan } from '../handover/coordinator.js';
import { afterAfternoonBoarding } from '../handover/custodyStage.js';
import { AppIcon } from './icons.js';

export function DetailHelp({ label, children }: { label: string; children: ReactNode }) {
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
          <button type="button" className="help-button" aria-label="Close Details" onClick={() => dialog.current?.close()}>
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
          ? 'warn'
          : child.currentHolder === 'school'
            ? 'info'
            : 'idle';
    return { label: child.currentHolder, tone };
  }
  if (child.expectedStages.length === 0) {
    return { label: 'Not Riding', tone: 'idle' };
  }
  if (afterAfternoonBoarding(child as ChildPlan)) {
    return { label: 'Ready for Pickup', tone: 'pass' };
  }
  const map: Readonly<Record<Holder, { label: string; tone: BadgeTone }>> = {
    guardian: child.lastReceiptHash ? { label: 'Picked Up', tone: 'pass' } : { label: 'At Home', tone: 'idle' },
    driver: { label: 'On Van', tone: 'warn' },
    school: { label: 'In School', tone: 'info' },
    collector: { label: 'With Collector', tone: 'pass' },
    released: { label: 'Self-Released', tone: 'pass' },
  };
  return map[child.currentHolder];
}

const STEP_META: readonly { phase: Phase; short: string; label: string }[] = [
  { phase: 'H1', short: 'H1', label: 'Morning Boarding' },
  { phase: 'H2', short: 'H2', label: 'School Arrival' },
  { phase: 'H3', short: 'H3', label: 'Afternoon Boarding' },
  { phase: 'H4', short: 'H4', label: 'Home Pickup' },
];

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

export function CustodyStepper({ plans }: { plans: ChildPlan[] }) {
  const doneIdx = progressIndexFor(plans);
  return (
    <div className="pp-stepper" aria-label="Custody Progress">
      <div className="pp-stepper-label">Custody Progress</div>
      <ol className="pp-stepper-track">
        {STEP_META.map((s, idx) => {
          const state = idx <= doneIdx ? 'done' : idx === doneIdx + 1 ? 'next' : 'upcoming';
          return (
            <li key={s.phase} className={`pp-step pp-step-${state}`}>
              <span className="pp-step-node">{s.short}</span>
              <span className="pp-step-text">{s.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
