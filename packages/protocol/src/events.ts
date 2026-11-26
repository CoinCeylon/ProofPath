import type { Holder, Role } from './custody.js';

// Every custody event the coordinator accepts, with its signer roles and its
// parent rule. The four standard handovers are H1–H4; the rest are the
// plan changes and exceptional handovers from the implementation plan.

export type EventShape =
  /** One family at a stop. The receiver offers, the giver returns. */
  | 'stop'
  /** A whole van batch at a school gate. Both sides sign their own observed set. */
  | 'gate'
  /** A single signer under explicit guardian-signed permission in the plan. */
  | 'release';

export interface EventRule {
  /** One-byte code inside signed messages. Never reuse a code. */
  readonly code: number;
  readonly shape: EventShape;
  readonly giver: readonly Role[];
  /** Empty for `release`, which has no receiving adult. */
  readonly receiver: readonly Role[];
  /** The holder after the event, or `receiver` when it depends on who received. */
  readonly holderAfter: Holder | 'receiver';
  /** Events whose receipt may be this event's parent for a child. Empty means the event starts a chain. */
  readonly parents: readonly EventKind[];
  /** Standard stages this event stands in for, when it is a plan change. */
  readonly replaces: readonly EventKind[];
}

export const EVENT_KINDS = [
  'H1',
  'H2',
  'H3',
  'H4',
  'direct_dropoff',
  'gate_pickup',
  'driver_transfer',
  'self_release',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_RULES: Readonly<Record<EventKind, EventRule>> = {
  H1: { code: 1, shape: 'stop', giver: ['guardian'], receiver: ['driver'], holderAfter: 'driver', parents: [], replaces: [] },
  H2: {
    code: 2,
    shape: 'gate',
    giver: ['driver'],
    receiver: ['gate_staff'],
    holderAfter: 'school',
    parents: ['H1', 'driver_transfer'],
    replaces: [],
  },
  H3: {
    code: 3,
    shape: 'gate',
    giver: ['gate_staff'],
    receiver: ['driver'],
    holderAfter: 'driver',
    parents: ['H2', 'direct_dropoff'],
    replaces: [],
  },
  H4: {
    code: 4,
    shape: 'stop',
    giver: ['driver'],
    receiver: ['guardian', 'collector'],
    holderAfter: 'receiver',
    parents: ['H3', 'driver_transfer'],
    replaces: [],
  },
  direct_dropoff: {
    code: 16,
    shape: 'stop',
    giver: ['guardian'],
    receiver: ['gate_staff'],
    holderAfter: 'school',
    parents: [],
    replaces: ['H1', 'H2'],
  },
  gate_pickup: {
    code: 17,
    shape: 'stop',
    giver: ['gate_staff'],
    receiver: ['guardian', 'collector'],
    holderAfter: 'receiver',
    parents: ['H2', 'direct_dropoff'],
    replaces: ['H3', 'H4'],
  },
  driver_transfer: {
    code: 18,
    shape: 'stop',
    giver: ['driver'],
    receiver: ['driver'],
    holderAfter: 'driver',
    parents: ['H1', 'H3', 'driver_transfer'],
    replaces: [],
  },
  self_release: {
    code: 19,
    shape: 'release',
    giver: ['driver'],
    receiver: [],
    holderAfter: 'released',
    parents: ['H3', 'driver_transfer'],
    replaces: ['H4'],
  },
};

/** How the receiving or giving adult was verified. Weaker modes are counted separately in seals. */
export const ATTESTATIONS = ['two_device', 'sms_otp'] as const;
export type Attestation = (typeof ATTESTATIONS)[number];
export const ATTESTATION_CODES: Readonly<Record<Attestation, number>> = { two_device: 1, sms_otp: 2 };

/** Longest allowed gap between an offer's issue time and its expiry. */
export const OFFER_TTL_MS = 30_000;

export function holderAfter(kind: EventKind, receiverRole: Role | undefined): Holder {
  const rule = EVENT_RULES[kind];
  if (rule.holderAfter !== 'receiver') return rule.holderAfter;
  if (receiverRole === 'guardian' || receiverRole === 'collector') return receiverRole;
  throw new Error(`${kind}: receiver role ${receiverRole ?? 'none'} cannot hold a child`);
}
