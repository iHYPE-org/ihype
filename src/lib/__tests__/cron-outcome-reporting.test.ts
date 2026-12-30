import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../../workers/cron';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cron worker outcome reporting', () => {
  it('logs a rejected outcome report and suppresses the heartbeat for a failed job', async () => {
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : '';
      requests.push({ url, method, body });
      if (url.endsWith('/api/cron/report-failure')) {
        const outcome = JSON.parse(body) as { path: string };
        return new Response('', { status: outcome.path.endsWith('/show-lifecycle') ? 503 : 200 });
      }
      if (url.endsWith('/api/cron/show-lifecycle')) return new Response('', { status: 500 });
      return new Response('', { status: 200 });
    }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const pending: Promise<unknown>[] = [];
    const context = { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: () => {} };

    await worker.scheduled(
      { cron: '*/5 * * * *', scheduledTime: 0 },
      { APP_BASE_URL: 'https://staging.invalid', CRON_SECRET: 'synthetic-only', HEARTBEAT_URL: 'https://heartbeat.invalid' },
      context,
    );
    await Promise.all(pending);

    const reports = requests.filter((request) => request.url.endsWith('/api/cron/report-failure'));
    expect(reports).toHaveLength(3);
    expect(reports.map((report) => JSON.parse(report.body))).toContainEqual({
      path: '/api/cron/show-lifecycle', status: 500,
    });
    expect(error).toHaveBeenCalledWith('[cron] outcome report for /api/cron/show-lifecycle returned 503');
    expect(requests.some((request) => request.url === 'https://heartbeat.invalid')).toBe(false);
  });
});
