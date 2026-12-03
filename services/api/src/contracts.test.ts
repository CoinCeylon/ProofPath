import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { API_CONTRACTS, CHAIN_DEPLOYMENTS } from './contracts/fixtures.js';
import { CONTRACT_DOMAINS, type ChainDeployments, type DomainContract } from './contracts/schemas.js';
import { DEFAULT_SEED } from './seed.js';

describe('API contracts and fixtures (Task B)', () => {
  it('publishes all 11 WBS API domains with request, response and failure fixtures', () => {
    expect(Object.keys(API_CONTRACTS).sort()).toEqual([...CONTRACT_DOMAINS].sort());
    expect(CONTRACT_DOMAINS).toHaveLength(11);

    for (const domain of CONTRACT_DOMAINS) {
      const contract = API_CONTRACTS[domain];
      expect(contract.domain).toBe(domain);
      expect(contract.endpoints.length).toBeGreaterThan(0);

      for (const endpoint of contract.endpoints) {
        expect(endpoint.path.startsWith('/api/')).toBe(true);
        expect(endpoint.responseStatus).toBeGreaterThanOrEqual(200);
        expect(endpoint.responseStatus).toBeLessThan(300);
        expect(endpoint.failures.length).toBeGreaterThan(0);
        for (const failure of endpoint.failures) {
          expect(failure.status).toBeGreaterThanOrEqual(400);
          expect(failure.body.error.length).toBeGreaterThan(0);
          expect(failure.body.message.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('aligns contract fixtures with the seeded trip ID from seed.ts', () => {
    const seededTripId = DEFAULT_SEED.trips[0]?.id;
    expect(seededTripId).toBe('trip-demo-1');
    const serialized = JSON.stringify(API_CONTRACTS);
    expect(serialized).toContain(seededTripId);
    expect(serialized).toContain('school-a');
    expect(serialized).toContain('child-1');
  });

  it('serves all contracts and individual domains over HTTP and returns 404 for unknown domains', async () => {
    const app = buildApp();

    const allRes = await app.inject({ method: 'GET', url: '/api/contracts' });
    expect(allRes.statusCode).toBe(200);
    const allBody = allRes.json() as { domains: string[]; contracts: Record<string, DomainContract> };
    expect(allBody.domains).toHaveLength(11);
    expect(allBody.contracts.handovers?.endpoints[0]?.path).toBe('/api/handovers');

    const oneRes = await app.inject({ method: 'GET', url: '/api/contracts/route-close' });
    expect(oneRes.statusCode).toBe(200);
    const oneBody = oneRes.json() as { contract: DomainContract };
    expect(oneBody.contract.domain).toBe('route-close');

    const missingRes = await app.inject({ method: 'GET', url: '/api/contracts/nonexistent' });
    expect(missingRes.statusCode).toBe(404);

    await app.close();
  });

  it('publishes the Midnight collector contract exactly as the Preprod run recorded it', async () => {
    const run = JSON.parse(readFileSync(new URL('../../../contracts/compact/preprod-run.json', import.meta.url), 'utf8')) as {
      network: string;
      contractAddress: string;
    };
    const collector = CHAIN_DEPLOYMENTS.midnight.collector;
    expect(collector.network).toBe(run.network);
    expect(collector.contractAddress).toBe(run.contractAddress);
    expect(collector.deployTxHash).toMatch(/^[0-9a-f]{64}$/);

    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/contracts' });
    expect((res.json() as { deployments: ChainDeployments }).deployments.midnight.collector.contractAddress).toBe(run.contractAddress);
    await app.close();
  });

  it('publishes the Cardano registry and trip seal exactly as the Preprod runs recorded them', async () => {
    const read = <T>(name: string) =>
      JSON.parse(readFileSync(new URL(`../../../contracts/deploy/${name}`, import.meta.url), 'utf8')) as T;
    const plan = read<{
      network: string;
      registry: { scriptHash: string; address: string };
      issuers: { id: string; kind: string; policyId: string }[];
      seal: { coordinatorKeyHash: string; policyId: string; address: string };
    }>('preprod-plan.json');
    const registryRun = read<{ mode: string; registryAddress: string; ranAt: string }>('preprod-run.json');
    const sealRun = read<{
      network: string;
      seal: { policyId: string; address: string };
      manifestDigest: string;
      dayStart: number;
      cutoff: number;
      txHash: string;
      ranAt: string;
      trips: { tripId: string; tripRef: string; unit: string; outcome: string; receiptsRoot: string }[];
    }>('preprod-seal-run.json');

    const { registry, tripSeal } = CHAIN_DEPLOYMENTS.cardano;
    expect(registry.network).toBe(plan.network);
    expect(registryRun.mode).toBe(plan.network);
    expect(registry.address).toBe(plan.registry.address);
    expect(registry.address).toBe(registryRun.registryAddress);
    expect(registry.scriptHash).toBe(plan.registry.scriptHash);
    expect(registry.deployedAt).toBe(registryRun.ranAt);
    expect(registry.issuers).toEqual(plan.issuers.map((i) => ({ issuerId: i.id, kind: i.kind, policyId: i.policyId })));

    expect(tripSeal.network).toBe(sealRun.network);
    expect(tripSeal.policyId).toBe(plan.seal.policyId);
    expect(tripSeal.address).toBe(plan.seal.address);
    expect(sealRun.seal).toEqual({ policyId: plan.seal.policyId, address: plan.seal.address });
    expect(tripSeal.coordinatorKeyHash).toBe(plan.seal.coordinatorKeyHash);
    expect(tripSeal.rehearsal).toEqual({
      txHash: sealRun.txHash,
      dayStart: sealRun.dayStart,
      cutoff: sealRun.cutoff,
      manifestDigest: sealRun.manifestDigest,
      sealedAt: sealRun.ranAt,
      trips: sealRun.trips.map((t) => ({
        tripId: t.tripId,
        tripRef: t.tripRef,
        unit: t.unit,
        outcome: t.outcome,
        receiptsRoot: t.receiptsRoot,
      })),
    });
    expect(tripSeal.rehearsal.trips.map((t) => t.outcome)).toEqual(['Complete', 'Discrepancy', 'Incomplete']);

    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/contracts' });
    const served = (res.json() as { deployments: ChainDeployments }).deployments.cardano;
    expect(served.registry.address).toBe(plan.registry.address);
    expect(served.tripSeal.rehearsal.txHash).toBe(sealRun.txHash);
    await app.close();
  });
});