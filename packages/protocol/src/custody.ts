// Shared custody vocabulary for the PWA, the coordinator and the fixtures.
// The signed evidence schema built on top of this is in events.ts and evidence.ts.

/** Bumped whenever a signed byte layout changes. Version 1: first evidence schema. */
export const PROTOCOL_VERSION = 1;

export const ROLES = ['guardian', 'driver', 'gate_staff', 'collector', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

/** One-byte role codes used inside signed messages. Never reuse a code. */
export const ROLE_CODES: Readonly<Record<Role, number>> = {
  guardian: 1,
  driver: 2,
  gate_staff: 3,
  collector: 4,
  reviewer: 5,
};

/** Who holds the child. Gate staff hold on behalf of the school; `released` is a recorded self-release. */
export type Holder = 'guardian' | 'driver' | 'school' | 'collector' | 'released';

export const PHASES = ['H1', 'H2', 'H3', 'H4'] as const;
export type Phase = (typeof PHASES)[number];

export interface PhaseRule {
  readonly name: string;
  readonly giver: readonly Role[];
  readonly receiver: readonly Role[];
  readonly holderAfter: Holder;
  /** Stop handovers are per family; gate handovers are signed as a batch. */
  readonly kind: 'stop' | 'gate';
}

export const PHASE_RULES: Readonly<Record<Phase, PhaseRule>> = {
  H1: { name: 'Morning boarding', giver: ['guardian'], receiver: ['driver'], holderAfter: 'driver', kind: 'stop' },
  H2: { name: 'School arrival', giver: ['driver'], receiver: ['gate_staff'], holderAfter: 'school', kind: 'gate' },
  H3: { name: 'Afternoon boarding', giver: ['gate_staff'], receiver: ['driver'], holderAfter: 'driver', kind: 'gate' },
  H4: { name: 'Home pickup', giver: ['driver'], receiver: ['guardian', 'collector'], holderAfter: 'guardian', kind: 'stop' },
};

export const SEAL_OUTCOMES = ['Complete', 'Discrepancy', 'Incomplete'] as const;
export type SealOutcome = (typeof SEAL_OUTCOMES)[number];
