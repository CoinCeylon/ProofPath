import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRIP_SEAL as WEB_TRIP_SEAL } from '../../../apps/web/src/audit/sealDeployment.js';
import { CHAIN_DEPLOYMENTS } from '../../../services/api/src/contracts/fixtures.js';

// Every copy of the released chain values must equal release.json. The plan
// test already proves the current Aiken build reproduces preprod-plan.json,
// so the validator hashes here are the ones the code compiles to.

const ROOT = resolve(import.meta.dirname, '../../..');
const read = <T>(path: string) => JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')) as T;

const release = read<{
  status: 'candidate' | 'released';
  tag: string;
  network: string;
  toolchain: { aiken: string; aikenStdlib: string; compact: string; compactRuntime: string };
  cardano: {
    registry: { scriptHash: string; address: string };
    tripSeal: { policyId: string; address: string; coordinatorKeyHash: string };
  };
  midnight: { collector: { contractAddress: string; deployTxHash: string } };
}>('release.json');

describe('release pin', () => {
  it('has the Cardano validators the plan, the seal run, the API and the web app use', () => {
    const plan = read<{ network: string; registry: { scriptHash: string; address: string }; seal: { policyId: string; address: string; coordinatorKeyHash: string; coordinatorKeyHex: string } }>(
      'contracts/deploy/preprod-plan.json',
    );
    const sealRun = read<{ network: string; seal: { policyId: string; address: string } }>('contracts/deploy/preprod-seal-run.json');
    const { registry, tripSeal } = release.cardano;

    expect(plan.network).toBe(release.network);
    expect(plan.registry).toEqual(registry);
    // The plan also keeps the coordinator's full key; its hash is what the validator is applied to.
    expect(plan.seal).toMatchObject(tripSeal);

    expect(sealRun.network).toBe(release.network);
    expect(sealRun.seal).toEqual({ policyId: tripSeal.policyId, address: tripSeal.address });

    const api = CHAIN_DEPLOYMENTS.cardano;
    expect({ scriptHash: api.registry.scriptHash, address: api.registry.address }).toEqual(registry);
    expect({ policyId: api.tripSeal.policyId, address: api.tripSeal.address, coordinatorKeyHash: api.tripSeal.coordinatorKeyHash }).toEqual(tripSeal);

    // The guardian's phone reads seals only at the address pinned in the app.
    expect(WEB_TRIP_SEAL).toEqual({ network: release.network, policyId: tripSeal.policyId, address: tripSeal.address });
  });

  it('has the Midnight collector contract the run, its receipts, the seal record and the API use', () => {
    const run = read<{ network: string; contractAddress: string; deployTxId: string }>('contracts/compact/preprod-run.json');
    const receipts = read<{ contractAddress: string; receipts: { identifier: string; hash?: string; confirmed: boolean }[] }>(
      'contracts/compact/preprod-receipts.json',
    );
    const sealRun = read<{ midnight: { contractAddress: string } }>('contracts/deploy/preprod-seal-run.json');
    const { contractAddress, deployTxHash } = release.midnight.collector;

    expect(run.network).toBe(release.network);
    expect(run.contractAddress).toBe(contractAddress);
    expect(receipts.contractAddress).toBe(contractAddress);
    expect(sealRun.midnight.contractAddress).toBe(contractAddress);
    // The run records the deploy by its identifier; the indexer gives its hash.
    expect(receipts.receipts.find((r) => r.identifier === run.deployTxId)).toMatchObject({ confirmed: true, hash: deployTxHash });

    const api = CHAIN_DEPLOYMENTS.midnight.collector;
    expect({ contractAddress: api.contractAddress, deployTxHash: api.deployTxHash }).toEqual(release.midnight.collector);
    expect(api.network).toBe(release.network);
  });

  it('has the toolchain the contracts are built with', () => {
    const toml = readFileSync(resolve(ROOT, 'contracts/aiken/aiken.toml'), 'utf8');
    expect(toml).toMatch(new RegExp(`^compiler = "${release.toolchain.aiken}"$`, 'm'));
    expect(toml).toMatch(new RegExp(`name = "aiken-lang/stdlib"\\s+version = "${release.toolchain.aikenStdlib}"`));

    const compactPkg = read<{ dependencies: Record<string, string> }>('contracts/compact/package.json');
    expect(compactPkg.dependencies['@midnight-ntwrk/compact-runtime']).toBe(release.toolchain.compactRuntime);
  });

  // The compiled contract is git-ignored; when it's here, it must come from the pinned compiler.
  it.skipIf(!existsSync(resolve(ROOT, 'contracts/compact/managed/collector/compiler/contract-info.json')))(
    'has the Compact compiler the collector contract was compiled with',
    () => {
      const info = read<{ 'compiler-version': string; 'runtime-version': string }>('contracts/compact/managed/collector/compiler/contract-info.json');
      expect(info['compiler-version']).toBe(release.toolchain.compact);
      expect(info['runtime-version']).toBe(release.toolchain.compactRuntime);
    },
  );

  it('names the tag the released commit gets', () => {
    expect(['candidate', 'released']).toContain(release.status);
    expect(release.tag).toMatch(/^release-[0-9a-z-]+$/);
  });
});
