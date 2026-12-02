import { Constr, Data, type LucidEvolution, type UTxO } from '@lucid-evolution/lucid';
import type { Approval, Credential, Registry } from '@proofpath/protocol';
import type { PreprodPlan } from './plan.js';

// Reads the credential registry back from chain: every token at the registry
// address, decoded with the datum it was locked with. The trip-seal validator
// reads the same outputs through reference inputs, so the relayer checks each
// batch against exactly what the validator will see.

export interface ChainRegistry {
  registry: Registry;
  /** The registry outputs, to pass as the seal transaction's reference inputs. */
  utxos: UTxO[];
}

/**
 * Decodes registry outputs into the protocol's Registry. Tokens under a policy
 * the plan doesn't know are ignored, the same as the validator, which trusts
 * only the trip's school policies. The chain has no mint time, so `mintedAt`
 * is 0 and `approvedAt` is 0.
 */
export function decodeRegistry(plan: PreprodPlan, utxos: UTxO[]): Registry {
  const byPolicy = new Map(plan.issuers.map((i) => [i.policyId, i]));
  const credentials: Credential[] = [];
  const approvals: Approval[] = [];
  for (const u of utxos) {
    if (!u.datum) continue;
    const datum = Data.from(u.datum) as Constr<Data>;
    for (const unit of Object.keys(u.assets)) {
      if (unit === 'lovelace') continue;
      const issuer = byPolicy.get(unit.slice(0, 56));
      if (!issuer) continue;
      const tokenName = unit.slice(56);
      if (datum.index === 0) {
        const [role, deviceKey, expiry] = datum.fields as [Constr<Data>, string, Constr<Data>];
        if (deviceKey !== tokenName) continue;
        const expiresAt = expiry.index === 0 ? Number(expiry.fields[0] as bigint) : undefined;
        credentials.push({
          issuerId: issuer.id,
          role: role.index === 0 ? 'driver' : 'gate_staff',
          publicKey: deviceKey,
          mintedAt: 0,
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });
      } else if (datum.index === 1) {
        const operator = byPolicy.get(datum.fields[0] as string);
        if (!operator || operator.policyId !== tokenName || issuer.kind !== 'school') continue;
        approvals.push({ schoolId: issuer.id, operatorId: operator.id, approvedAt: 0 });
      }
    }
  }
  return {
    issuers: plan.issuers.map((i) => ({ id: i.id, kind: i.kind, publicKey: i.publicKeyHex })),
    credentials,
    approvals,
  };
}

export async function readChainRegistry(lucid: LucidEvolution, plan: PreprodPlan): Promise<ChainRegistry> {
  const utxos = await lucid.utxosAt(plan.registry.address);
  return { registry: decodeRegistry(plan, utxos), utxos };
}
