import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { API_CONTRACTS } from './contracts/fixtures.js';
import { CONTRACT_DOMAINS, type DomainContract } from './contracts/schemas.js';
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
});