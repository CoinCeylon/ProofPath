// Shared custody vocabulary for the PWA, the coordinator and the fixtures.
// The signed evidence schema (exact signed bytes, gate scope, parent maps,
// seal outcomes) is added on top of this in the 25 Nov evidence schema task.

export const PROTOCOL_VERSION = 0;

export const ROLES = ['guardian', 'driver', 'gate_staff', 'collector', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

/** Who ends up holding the child. Gate staff hold on behalf of the school. */
export type Holder = 'guardian' | 'driver' | 'school' | 'collector';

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
