import type { FastifyInstance } from 'fastify';
import { PROTOCOL_VERSION } from '@proofpath/protocol';
import { API_CONTRACTS } from '../contracts/fixtures.js';
import { CONTRACT_DOMAINS, type ContractDomain } from '../contracts/schemas.js';

function isContractDomain(value: string): value is ContractDomain {
  return (CONTRACT_DOMAINS as readonly string[]).includes(value);
}

export function registerContractRoutes(app: FastifyInstance): void {
  // Publishes all 11 API contract specifications and request/response/failure fixtures.
  app.get('/api/contracts', async () => ({
    protocolVersion: PROTOCOL_VERSION,
    domains: CONTRACT_DOMAINS,
    contracts: API_CONTRACTS,
  }));

  app.get<{ Params: { domain: string } }>('/api/contracts/:domain', async (req, reply) => {
    const { domain } = req.params;
    if (!isContractDomain(domain)) {
      return reply.code(404).send({
        error: 'contract_not_found',
        message: `Unknown contract domain: ${domain}`,
        details: { availableDomains: CONTRACT_DOMAINS },
      });
    }

    return {
      protocolVersion: PROTOCOL_VERSION,
      contract: API_CONTRACTS[domain],
    };
  });
}