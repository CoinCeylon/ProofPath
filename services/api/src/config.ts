export interface StagingConfig {
  publicOrigin: string | null;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string | null;
  smsProvider: 'textlk' | 'mock';
  smsApiKey: string | null;
  smsSenderId: string;
  smsTestRecipient: string | null;
}

export interface PublicStagingStatus {
  publicOrigin: string | null;
  httpsReady: boolean;
  pushConfigured: boolean;
  vapidPublicKey: string | null;
  smsMode: 'live' | 'mock';
  smsConfigured: boolean;
  hasTestRecipient: boolean;
  blockers: string[];
}

function cleanEnv(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function loadStagingConfig(env: NodeJS.ProcessEnv = process.env): StagingConfig {
  const provider = cleanEnv(env.SMS_PROVIDER);
  return {
    publicOrigin: cleanEnv(env.PUBLIC_ORIGIN),
    vapidPublicKey: cleanEnv(env.VAPID_PUBLIC_KEY),
    vapidPrivateKey: cleanEnv(env.VAPID_PRIVATE_KEY),
    vapidSubject: cleanEnv(env.VAPID_SUBJECT),
    smsProvider: provider === 'textlk' ? 'textlk' : 'mock',
    smsApiKey: cleanEnv(env.SMS_API_KEY),
    smsSenderId: cleanEnv(env.SMS_SENDER_ID) ?? 'ProofPath',
    smsTestRecipient: cleanEnv(env.SMS_TEST_RECIPIENT),
  };
}

export function getPublicStagingStatus(config: StagingConfig): PublicStagingStatus {
  const httpsReady = Boolean(config.publicOrigin?.startsWith('https://'));
  const pushConfigured = Boolean(config.vapidPublicKey && config.vapidPrivateKey && config.vapidSubject);
  const liveSmsReady = config.smsProvider === 'textlk' && Boolean(config.smsApiKey);
  const hasTestRecipient = Boolean(config.smsTestRecipient);

  const blockers: string[] = [];
  if (!httpsReady) blockers.push('PUBLIC_ORIGIN is not set to a trusted https:// staging URL');
  if (!pushConfigured) blockers.push('Web Push VAPID keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) not configured');
  if (!hasTestRecipient) blockers.push('SMS_TEST_RECIPIENT is not configured');
  if (config.smsProvider === 'mock' || !config.smsApiKey) {
    blockers.push('Outbound SMS running in mock mode (set SMS_PROVIDER=textlk and SMS_API_KEY for live SMS)');
  }

  return {
    publicOrigin: config.publicOrigin,
    httpsReady,
    pushConfigured,
    vapidPublicKey: config.vapidPublicKey,
    smsMode: liveSmsReady ? 'live' : 'mock',
    smsConfigured: liveSmsReady && hasTestRecipient,
    hasTestRecipient,
    blockers,
  };
}