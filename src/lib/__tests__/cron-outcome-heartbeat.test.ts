import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../../workers/cron';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('cron heartbeat requires outcome reporting', () => {
  for (const scenario of [
    { name: 'rejected outcome', report: 'reject', jobFails: false, heartbeat: false },
    { name: 'outcome network failure', report: 'throw', jobFails: false, heartbeat: false },
    { name: 'failed job', report: 'ok', jobFails: true, heartbeat: false },
    { name: 'healthy jobs and outcomes', report: 'ok', jobFails: false, heartbeat: true },
  ] as const) {
    it(scenario.name, async () => {
      const urls: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith('/api/cron/report-failure')) {
          if (scenario.report === 'throw') throw new Error('synthetic network failure');
          return new Response('', { status: scenario.report === 'reject' ? 503 : 200 });
        }
        return new Response('', {
          status: scenario.jobFails && url.endsWith('/show-lifecycle') ? 500 : 200,
        });
      }));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const pending: Promise<unknown>[] = [];
      await worker.scheduled(
        { cron: '*/5 * * * *', scheduledTime: 0 },
        { APP_BASE_URL: 'https://staging.invalid', CRON_SECRET: 'synthetic', HEARTBEAT_URL: 'https://heartbeat.invalid' },
        { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: () => {} },
      );
      await Promise.all(pending);
      expect(urls.filter((url) => url.endsWith('/api/cron/report-failure'))).toHaveLength(3);
      expect(urls.some((url) => url === 'https://heartbeat.invalid')).toBe(scenario.heartbeat);
    });
  }
});
