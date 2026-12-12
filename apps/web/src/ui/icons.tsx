const paths = {
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z',
  'mode-user': 'M15 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 4a4 4 0 0 1 0 7 M18 14a4 4 0 0 1 3 4v2',
  'mode-dev': 'm7 7-5 5 5 5 m10-10 5 5-5 5 m-4-14-3 18',
  guardian: 'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5z m-4 10 3 3 5-6',
  driver: 'M4 16V6h13l4 6v4H4 M14 6v6h7 M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M20 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  gate_staff: 'm3 11 9-8 9 8 M5 10v11h14V10 M10 21v-7h4v7',
  collector: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z M15 8v1m0 3v1m0 3v1',
  reviewer: 'M12 3 4 6v5c0 4 2 7 5 9 M15 5l5 1v4 M18 15a4 4 0 1 1-8 0 4 4 0 0 1 8 0 m-1 3 4 4',
  records: 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8m-8 4h6',
  device: 'M6 2.5h12v19H6z M10 18h4',
  checks: 'M4 3h16v18H4z m3 5 1.5 1.5L11 7 M14 8h3 M7 15l1.5 1.5L11 14 M14 15h3',
  alerts: 'M4 17h16l-2-3v-4a6 6 0 0 0-12 0v4z M10 20a2 2 0 0 0 4 0',
  issuer: 'M13 8a5 5 0 1 1 2 4l-7 8H4v-4l7-7 M17 7h.01',
  handover: 'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 13v4h6m-8 4h4v-2m4 1v1',
  home: 'm3 11 9-8 9 8 M5 10v11h14V10 M10 21v-7h4v7',
  back: 'M20 12H4m7-7-7 7 7 7',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
  refresh: 'M20 4v6h-6 M20 10a8 8 0 1 0 .3 4',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  chevron: 'm9 5 7 7-7 7',
  help: 'M8.5 8.5a3.5 3.5 0 1 1 5.8 2.6c-1.3 1.1-2.3 1.6-2.3 3.6 M12 18.5v.5',
  close: 'm6 6 12 12 M18 6 6 18',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  signing: 'm4 16-1 5 5-1L20 8l-4-4z M13 7l4 4',
  offline: 'M4 4h16v12H4z M8 20h8 M12 16v4',
  audio: 'M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
  wake: 'M12 2v9 M7 5a8 8 0 1 0 10 0',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 7.5-2',
  bus: 'M5 4h14v12H5z M5 10h14 M8 19v-3 M16 19v-3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  warn: 'M12 3l10 18H2z M12 10v5 M12 18v.5',
  idle: 'M6 12h12',
};

export type IconName = keyof typeof paths;

export function AppIcon({ name, size = 24, className = '' }: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square"
      strokeLinejoin="miter" className={`pp-icon ${className}`.trim()}>
      <path d={paths[name]} />
    </svg>
  );
}
