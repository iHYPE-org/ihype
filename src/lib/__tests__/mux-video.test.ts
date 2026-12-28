import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { getMuxUploadMode, isVideoUploadEnabled, isWithinPilotVideoDuration, MAX_VIDEO_DURATION_SECS, verifyMuxWebhookSignature } from '@/lib/mux-video';
import { isAllowedMuxDirectUploadUrl } from '@/lib/mux-upload-url';

describe('Mux video security', () => {
  it('accepts only the documented HTTPS Mux direct upload hosts', () => {
    for (const url of [
      'https://storage.googleapis.com/video-uploads/signed',
      'https://uploads.mux.com/direct/signed',
      'https://regional-upload.mux.com/upload?signature=fixture',
    ]) {
      expect(isAllowedMuxDirectUploadUrl(url)).toBe(true);
    }
  });
  it('rejects deceptive hosts, credentials in URLs, and non-HTTPS schemes', () => {
    for (const url of [
      'https://storage.googleapis.com.attacker.example/file',
      'https://uploads.mux.com.attacker.example/file',
      'https://attacker.example/redirect/https://uploads.mux.com',
      'https://uploads.mux.com@attacker.example/file',
      'https://attacker.example@uploads.mux.com/file',
      'https://mux.com/file',
      'http://uploads.mux.com/file',
      'javascript:alert(1)',
      'not-a-url',
      '',
      null,
    ]) {
      expect(isAllowedMuxDirectUploadUrl(url)).toBe(false);
    }
  });
  it('keeps both video rollout flags explicitly disabled in production configuration', () => {
    const wrangler = readFileSync(new URL('../../../wrangler.toml', import.meta.url), 'utf8');
    const vars = wrangler.split('[vars]')[1]?.split('[[kv_namespaces]]')[0] ?? '';
    const lines = vars.split('\n').map(line => line.trim());
    for (const key of ['FEATURE_ENABLE_VIDEO_UPLOADS', 'FEATURE_ENABLE_R2_VIDEO_ARCHIVE']) {
      const definitions = lines.filter(line => line.startsWith(`${key} = `));
      expect(definitions, `${key} must have exactly one explicit false value`).toEqual([`${key} = "false"`]);
    }
  });
  it('is off unless explicitly configured', () => {
    expect(isVideoUploadEnabled()).toBe(false);
  });
  it('rejects overlong and unknown video durations to protect Mux spending', () => {
    expect(MAX_VIDEO_DURATION_SECS).toBe(900);
    expect(isWithinPilotVideoDuration(900)).toBe(true);
    expect(isWithinPilotVideoDuration(901)).toBe(false);
    expect(isWithinPilotVideoDuration(0)).toBe(false);
    expect(isWithinPilotVideoDuration(Number.NaN)).toBe(false);
    expect(isWithinPilotVideoDuration(undefined)).toBe(false);
  });
  it('rejects missing, stale, and malformed signatures', async () => {
    expect(await verifyMuxWebhookSignature('{}', null, 'secret', 1700000000)).toBe(false);
    expect(await verifyMuxWebhookSignature('{}', 't=1700000000,v1=bad', 'secret', 1700000000)).toBe(false);
    expect(await verifyMuxWebhookSignature('{}', 't=1700000000,v1='+'0'.repeat(64), 'secret', 1700000301)).toBe(false);
  });
  it('accepts the raw signed payload but rejects a modified payload', async () => {
    const text = new TextEncoder();
    const signed = '{"type":"video.asset.ready"}';
    const time = 1700000000;
    const key = await crypto.subtle.importKey('raw', text.encode('webhook-test-secret'), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
    const signatureBytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(`${time}.${signed}`)));
    const hex = [...signatureBytes].map(v=>v.toString(16).padStart(2,'0')).join('');
    expect(await verifyMuxWebhookSignature(signed, `t=${time},v1=${hex}`, 'webhook-test-secret', time)).toBe(true);
    expect(await verifyMuxWebhookSignature(signed+' ', `t=${time},v1=${hex}`, 'webhook-test-secret', time)).toBe(false);
  });
});

describe('Mux environment isolation', () => {
  it('permits free test-only uploads exclusively with matching staging origins and paid uploads disabled', () => {
    for (const key of ['MUX_TOKEN_ID', 'MUX_TOKEN_SECRET', 'MUX_WEBHOOK_SECRET']) vi.stubEnv(key, 'test-fixture-value');
    vi.stubEnv('FEATURE_ENABLE_VIDEO_UPLOADS', 'false');
    vi.stubEnv('FEATURE_ENABLE_VIDEO_TEST_UPLOADS', 'true');
    vi.stubEnv('AUTH_URL', 'https://staging.ihype.org');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://staging.ihype.org');
    try {
      expect(getMuxUploadMode()).toBe('test');
      vi.stubEnv('FEATURE_ENABLE_VIDEO_UPLOADS', 'true');
      expect(getMuxUploadMode()).toBe('disabled');
      vi.stubEnv('FEATURE_ENABLE_VIDEO_UPLOADS', 'false');
      vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ihype.org');
      expect(getMuxUploadMode()).toBe('disabled');
      vi.stubEnv('AUTH_URL', 'https://ihype.org');
      expect(getMuxUploadMode()).toBe('disabled');
      vi.stubEnv('FEATURE_ENABLE_VIDEO_TEST_UPLOADS', 'false');
      expect(getMuxUploadMode()).toBe('disabled');
      vi.stubEnv('FEATURE_ENABLE_VIDEO_UPLOADS', 'true');
      expect(getMuxUploadMode()).toBe('live');
      vi.stubEnv('AUTH_URL', 'https://staging.ihype.org');
      expect(getMuxUploadMode()).toBe('disabled');
    } finally { vi.unstubAllEnvs(); }
  });
  it('keeps the test-only flag limited to staging configuration', () => {
    const stage = readFileSync(new URL('../../../wrangler.staging.toml', import.meta.url), 'utf8');
    const prod = readFileSync(new URL('../../../wrangler.toml', import.meta.url), 'utf8');
    expect(stage).toContain('FEATURE_ENABLE_VIDEO_TEST_UPLOADS = "true"');
    expect(stage).toContain('FEATURE_ENABLE_VIDEO_UPLOADS = "false"');
    expect(prod).not.toContain('FEATURE_ENABLE_VIDEO_TEST_UPLOADS = "true"');
  });
});
