import { describe, it, expect, vi } from 'vitest';
import {
  buildPrivacySafePushPayload,
  classifyProviderOutcome,
  dispatchClaimedBatch,
  MAX_PUSH_ATTEMPTS,
  verifyWebhookSecret,
  type ClaimedDelivery,
} from '@/lib/mobile/push-dispatch';

function makeClaimed(overrides: Partial<ClaimedDelivery> = {}): ClaimedDelivery {
  return {
    delivery_id: 'del-1',
    notification_id: 'not-1',
    token_id: 'tok-1',
    provider: 'fcm',
    environment: 'production',
    device_token: 'fcm-device-token-123456789012345678901234567890',
    attempt_count: 1,
    notification_type: 'forum_reply',
    title: 'New reply on your thread',
    body: 'Someone replied to "Best maimai DX cabinets in Shinjuku".',
    deep_link_path: '/forum/44444444-4444-4444-8444-444444444444?post=55555555-5555-4555-8555-555555555555',
    dedupe_key: 'forum_reply:44444444:1234',
    ...overrides,
  };
}

describe('Push notification security, privacy & reliability (CAP-6)', () => {
  it('validates internal webhook secret in constant time', () => {
    expect(verifyWebhookSecret('super-secret-value', 'super-secret-value')).toBe(true);
    expect(verifyWebhookSecret('super-secret-value', 'super-secret-valuX')).toBe(false);
    expect(verifyWebhookSecret('super-secret-value', 'short')).toBe(false);
    expect(verifyWebhookSecret('', 'anything')).toBe(false);
    expect(verifyWebhookSecret('secret', null)).toBe(false);
  });

  it('builds privacy-safe payloads and neutralizes malicious deep links', () => {
    const safe = buildPrivacySafePushPayload(makeClaimed());
    expect(safe.canonicalUrl).toBe(
      'https://rhyvia.app/forum/44444444-4444-4444-8444-444444444444?post=55555555-5555-4555-8555-555555555555'
    );
    expect(safe.channelId).toBe('forum');

    const malicious = buildPrivacySafePushPayload(
      makeClaimed({
        deep_link_path: 'https://evil.example/phish',
        title: 'Line1\nLine2\tExtra',
        notification_type: 'account_security',
      })
    );
    expect(malicious.deepLinkPath).toBe('/');
    expect(malicious.canonicalUrl).toBe('https://rhyvia.app/');
    expect(malicious.title).toBe('Line1 Line2 Extra');
    expect(malicious.channelId).toBe('security');

    const traversal = buildPrivacySafePushPayload(makeClaimed({ deep_link_path: '/forum/../admin' }));
    expect(traversal.deepLinkPath).toBe('/');
  });

  it('invalidates stale tokens on FCM UNREGISTERED and APNs 410/BadDeviceToken', () => {
    const fcmGone = classifyProviderOutcome('fcm', { httpStatus: 404, errorCode: 'UNREGISTERED' }, 1);
    expect(fcmGone.status).toBe('failed_permanent');
    expect(fcmGone.invalidateToken).toBe(true);

    const apnsGone = classifyProviderOutcome('apns', { httpStatus: 410, errorCode: 'Unregistered' }, 1);
    expect(apnsGone.status).toBe('failed_permanent');
    expect(apnsGone.invalidateToken).toBe(true);

    const apnsBad = classifyProviderOutcome('apns', { httpStatus: 400, errorCode: 'BadDeviceToken' }, 1);
    expect(apnsBad.status).toBe('failed_permanent');
    expect(apnsBad.invalidateToken).toBe(true);
  });

  it('does NOT invalidate user tokens when server provider credentials are invalid or unconfigured', () => {
    const now = new Date('2026-12-01T00:00:00.000Z');

    const badCreds = classifyProviderOutcome('fcm', { httpStatus: 401, errorCode: 'UNAUTHENTICATED' }, 1, now);
    expect(badCreds.status).toBe('failed_retryable');
    expect(badCreds.invalidateToken).toBe(false);
    expect(badCreds.nextRetryAt).toBe('2026-12-01T00:01:00.000Z');

    const unconfigured = classifyProviderOutcome(
      'apns',
      { httpStatus: 503, errorCode: 'PROVIDER_UNCONFIGURED_APNS' },
      2,
      now
    );
    expect(unconfigured.status).toBe('failed_retryable');
    expect(unconfigured.invalidateToken).toBe(false);
    expect(unconfigured.nextRetryAt).toBe('2026-12-01T00:05:00.000Z');
  });

  it('marks delivery failed_permanent upon retry exhaustion', () => {
    const exhausted = classifyProviderOutcome('fcm', { httpStatus: 503, errorCode: 'UNAVAILABLE' }, MAX_PUSH_ATTEMPTS);
    expect(exhausted.status).toBe('failed_permanent');
    expect(exhausted.invalidateToken).toBe(false);
    expect(exhausted.errorCode).toBe('UNAVAILABLE_RETRY_EXHAUSTED');
  });

  it('handles dry-run, revoked tokens, mixed FCM/APNs outcomes, and network errors cleanly', async () => {
    const completed: Array<{ id: string; status: string; code: string | null; invalidated: boolean }> = [];

    const summary = await dispatchClaimedBatch(
      {
        claimBatch: async () => [
          makeClaimed({ delivery_id: 'd1', provider: 'fcm' }),
          makeClaimed({ delivery_id: 'd2', provider: 'apns', environment: 'sandbox' }),
          makeClaimed({ delivery_id: 'd3', token_id: null, device_token: null }),
          makeClaimed({ delivery_id: 'd4', provider: 'fcm', attempt_count: 1 }),
        ],
        sendFcm: async (token) => {
          if (token.includes('1234')) return { httpStatus: 200 };
          return { httpStatus: 503, errorCode: 'UNAVAILABLE' };
        },
        sendApns: async () => ({ httpStatus: 410, errorCode: 'Unregistered' }),
        completeDelivery: async (id, status, code, _next, invalidated) => {
          completed.push({ id, status, code, invalidated });
        },
        now: () => new Date('2026-12-01T00:00:00.000Z'),
      },
      { dryRun: false }
    );

    expect(summary).toEqual({
      claimed: 4,
      sent: 2,
      retryable: 0,
      permanentFailed: 1,
      tokensInvalidated: 1,
      dryRun: false,
    });
    expect(completed.find((c) => c.id === 'd2')).toEqual({
      id: 'd2',
      status: 'failed_permanent',
      code: 'UNREGISTERED',
      invalidated: true,
    });
    expect(completed.find((c) => c.id === 'd3')).toEqual({
      id: 'd3',
      status: 'suppressed',
      code: 'TOKEN_GONE',
      invalidated: false,
    });

    const dryComplete = vi.fn().mockResolvedValue(undefined);
    const sendFcmSpy = vi.fn();
    const drySummary = await dispatchClaimedBatch(
      {
        claimBatch: async () => [makeClaimed({ delivery_id: 'dry-1' })],
        sendFcm: sendFcmSpy,
        sendApns: vi.fn(),
        completeDelivery: dryComplete,
      },
      { dryRun: true }
    );
    expect(drySummary.dryRun).toBe(true);
    expect(drySummary.sent).toBe(1);
    expect(sendFcmSpy).not.toHaveBeenCalled();
    expect(dryComplete).toHaveBeenCalledWith('dry-1', 'sent', 'DRY_RUN', null, false);
  });
});
