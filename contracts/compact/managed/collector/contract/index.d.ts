import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export type PlanEntry = { version: bigint;
                          planCommitment: Uint8Array;
                          collectorsRoot: { field: bigint }
                        };

export type Witnesses<PS> = {
  coordinatorSecret(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  collectorSecret(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  collectorPath(context: __compactRuntime.WitnessContext<Ledger, PS>,
                commitment_0: Uint8Array): [PS, { leaf: Uint8Array,
                                                  path: { sibling: { field: bigint
                                                                   },
                                                          goes_left: boolean
                                                        }[]
                                                }];
}

export type ImpureCircuits<PS> = {
  publishPlan(context: __compactRuntime.CircuitContext<PS>,
              trip_0: Uint8Array,
              version_0: bigint,
              planCommitment_0: Uint8Array,
              collectorsRoot_0: { field: bigint }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  collect(context: __compactRuntime.CircuitContext<PS>,
          trip_0: Uint8Array,
          version_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
}

export type ProvableCircuits<PS> = {
  publishPlan(context: __compactRuntime.CircuitContext<PS>,
              trip_0: Uint8Array,
              version_0: bigint,
              planCommitment_0: Uint8Array,
              collectorsRoot_0: { field: bigint }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  collect(context: __compactRuntime.CircuitContext<PS>,
          trip_0: Uint8Array,
          version_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
}

export type PureCircuits = {
  coordinatorKey(secret_0: Uint8Array): Uint8Array;
  passCommitment(secret_0: Uint8Array): Uint8Array;
  oneTimeTag(secret_0: Uint8Array, trip_0: Uint8Array, version_0: bigint): Uint8Array;
}

export type Circuits<PS> = {
  coordinatorKey(context: __compactRuntime.CircuitContext<PS>,
                 secret_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  passCommitment(context: __compactRuntime.CircuitContext<PS>,
                 secret_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  oneTimeTag(context: __compactRuntime.CircuitContext<PS>,
             secret_0: Uint8Array,
             trip_0: Uint8Array,
             version_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  publishPlan(context: __compactRuntime.CircuitContext<PS>,
              trip_0: Uint8Array,
              version_0: bigint,
              planCommitment_0: Uint8Array,
              collectorsRoot_0: { field: bigint }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  collect(context: __compactRuntime.CircuitContext<PS>,
          trip_0: Uint8Array,
          version_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
}

export type Ledger = {
  readonly coordinator: Uint8Array;
  plans: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): PlanEntry;
    [Symbol.iterator](): Iterator<[Uint8Array, PlanEntry]>
  };
  usedTags: {
    isEmpty(): boolean;
    size(): bigint;
    member(elem_0: Uint8Array): boolean;
    [Symbol.iterator](): Iterator<Uint8Array>
  };
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>,
               coordinatorKeyHash_0: Uint8Array): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;
