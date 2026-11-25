import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadStagingConfig, type PublicStagingStatus } from './config.js';

describe('HTTPS staging, push keys and SMS config (Task C)', () => {
  it('exposes safe staging status and VAPID public key without leaking secrets', async () => {
    const stagingConfig = loadStagingConfig({
      PUBLIC_ORIGIN: 'https://staging.proofpath.example',
      VAPID_PUBLIC_KEY: 'BPublicDemoVapidKey',
      VAPID_PRIVATE_KEY: 'SUPER_SECRET_VAPID_PRIVATE_KEY',
      VAPID_SUBJECT: 'mailto:team@proofpath.example',
      SMS_PROVIDER: 'textlk',
      SMS_API_KEY: 'SUPER_SECRET_SMS_TOKEN',
      SMS_SENDER_ID: 'ProofPath',
      SMS_TEST_RECIPIENT: '94770000000',
    });

    const app = buildApp({ stagingConfig });
    const res = await app.inject({ method: 'GET', url: '/api/staging/config' });
    expect(res.statusCode).toBe(200);

    const rawText = res.body;
    expect(rawText).not.toContain('SUPER_SECRET_VAPID_PRIVATE_KEY');
    expect(rawText).not.toContain('SUPER_SECRET_SMS_TOKEN');
    expect(rawText).not.toContain('94770000000');

    const body = res.json() as PublicStagingStatus;
    expect(body.httpsReady).toBe(true);
    expect(body.pushConfigured).toBe(true);
    expect(body.vapidPublicKey).toBe('BPublicDemoVapidKey');
    expect(body.smsMode).toBe('live');
    expect(body.smsConfigured).toBe(true);
    expect(body.blockers).toEqual([]);

    await app.close();
  });

  it('logs clear blockers when HTTPS, push keys or SMS gateway are not yet configured', async () => {
    const app = buildApp({ stagingConfig: loadStagingConfig({}) });
    const res = await app.inject({ method: 'GET', url: '/api/staging/config' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as PublicStagingStatus;
    expect(body.httpsReady).toBe(false);
    expect(body.pushConfigured).toBe(false);
    expect(body.smsMode).toBe('mock');
    expect(body.blockers.length).toBeGreaterThanOrEqual(3);

    await app.close();
  });

  it('requires auth for POST /api/staging/sms-test and supports mock mode when recipient is set', async () => {
    const unconfiguredApp = buildApp({ stagingConfig: loadStagingConfig({}) });
    const unauth = await unconfiguredApp.inject({ method: 'POST', url: '/api/staging/sms-test' });
    expect(unauth.statusCode).toBe(401);

    const missingRecipient = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/staging/sms-test',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(missingRecipient.statusCode).toBe(400);
    await unconfiguredApp.close();

    const mockApp = buildApp({
      stagingConfig: loadStagingConfig({ SMS_TEST_RECIPIENT: '94770000000' }),
    });
    const okRes = await mockApp.inject({
      method: 'POST',
      url: '/api/staging/sms-test',
      headers: { 'x-actor-id': 'reviewer-1' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ sent: true, mode: 'mock', provider: 'mock' });
    await mockApp.close();
  });
});