import { describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function listen(server: Server) {
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback listener failed');
  return address.port;
}

describe('cron Worker local runtime rehearsal', () => {
  it('reports failed and healthy jobs and only sends a heartbeat for a healthy batch', async () => {
    const seen: Array<{ path: string; ok?: boolean; status?: number }> = [];
    let healthy = false;
    let heartbeats = 0;
    let rejectReports = false;
    const stub = createServer((request, response) => {
      if (request.url === '/heartbeat') {
        heartbeats += 1;
        response.writeHead(200).end();
      } else if (request.url === '/api/cron/report-failure') {
        let body = '';
        request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
        request.on('end', () => {
          const report = JSON.parse(body) as { path: string; ok?: boolean; status?: number };
          seen.push(report);
          response.writeHead(rejectReports || (!healthy && report.path.endsWith('/show-lifecycle')) ? 503 : 200).end();
        });
      } else if (request.url?.startsWith('/api/cron/')) {
        response.writeHead(!healthy && request.url.endsWith('/show-lifecycle') ? 500 : 200).end();
      } else {
        response.writeHead(404).end();
      }
    });

    const temp = await mkdtemp(join(tmpdir(), 'ihype-cron-rehearsal-'));
    let child: ChildProcess | undefined;
    let logs = '';
    try {
      const stubPort = await listen(stub);
      // Obtain a local port without binding a publicly reachable address.
      const reservation = createServer();
      const workerPort = await listen(reservation);
      await new Promise<void>((resolveClose) => reservation.close(() => resolveClose()));
      const config = join(temp, 'wrangler.json');
      await writeFile(config, JSON.stringify({
        name: 'ihype-cron-local-rehearsal',
        main: resolve('workers/cron.ts'),
        compatibility_date: '2026-07-30',
        vars: {
          APP_BASE_URL: `http://127.0.0.1:${stubPort}`,
          CRON_SECRET: 'synthetic-local-only',
          HEARTBEAT_URL: `http://127.0.0.1:${stubPort}/heartbeat`,
        },
      }));
      const workerProcess = spawn(process.execPath, [
        resolve('node_modules/wrangler/bin/wrangler.js'), 'dev',
        '--local', '--test-scheduled', '--ip', '127.0.0.1',
        '--port', String(workerPort), '--config', config,
      ], {
        cwd: process.cwd(),
        env: {
          PATH: process.env.PATH ?? '',
          HOME: temp,
          TMPDIR: temp,
          CI: 'true',
          WRANGLER_SEND_METRICS: 'false',
          NO_COLOR: '1',
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = workerProcess;
      workerProcess.stdout?.on('data', (chunk: Buffer) => { logs += chunk.toString(); });
      workerProcess.stderr?.on('data', (chunk: Buffer) => { logs += chunk.toString(); });

      const base = `http://127.0.0.1:${workerPort}`;
      let ready = false;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (workerProcess.exitCode !== null) throw new Error(`Local Worker exited early: ${logs.slice(-3000)}`);
        try {
          await fetch(base + '/', { signal: AbortSignal.timeout(1000) });
          ready = true;
          break;
        } catch { await sleep(250); }
      }
      if (!ready) throw new Error(`Local Worker did not start: ${logs.slice(-3000)}`);
      const trigger = base + '/cdn-cgi/local/scheduled?cron=' + encodeURIComponent('*/5 * * * *');
      const first = await fetch(trigger, { signal: AbortSignal.timeout(15_000) });
      expect(first.ok).toBe(true);
      for (let attempt = 0; attempt < 80 && seen.length < 3; attempt += 1) await sleep(100);
      expect(seen).toHaveLength(3);
      expect(seen).toContainEqual({ path: '/api/cron/show-lifecycle', status: 500 });
      expect(heartbeats).toBe(0);
      for (let attempt = 0; attempt < 40 && !logs.includes('outcome report for /api/cron/show-lifecycle returned 503'); attempt += 1) await sleep(100);
      expect(logs).toContain('outcome report for /api/cron/show-lifecycle returned 503');

      healthy = true;
      const second = await fetch(trigger, { signal: AbortSignal.timeout(15_000) });
      expect(second.ok).toBe(true);
      for (let attempt = 0; attempt < 80 && (seen.length < 6 || heartbeats < 1); attempt += 1) await sleep(100);
      expect(seen.slice(3)).toHaveLength(3);
      expect(seen.slice(3).every((report) => report.ok === true)).toBe(true);
      expect(heartbeats).toBe(1);

      // The jobs can succeed while the reporting route is unavailable. A
      // heartbeat in that state would conceal a failure in monitoring.
      rejectReports = true;
      const third = await fetch(trigger, { signal: AbortSignal.timeout(15_000) });
      expect(third.ok).toBe(true);
      for (let attempt = 0; attempt < 80 && seen.length < 9; attempt += 1) await sleep(100);
      expect(seen.slice(6)).toHaveLength(3);
      for (let attempt = 0; attempt < 40 && !logs.includes('3/3 jobs or outcome reports failed; heartbeat suppressed'); attempt += 1) await sleep(100);
      expect(logs).toContain('3/3 jobs or outcome reports failed; heartbeat suppressed');
      expect(heartbeats).toBe(1);
    } finally {
      child?.kill('SIGTERM');
      if (child && child.exitCode === null) {
        await Promise.race([new Promise<void>((resolveExit) => child?.once('exit', () => resolveExit())), sleep(3000)]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      await new Promise<void>((resolveClose) => stub.close(() => resolveClose()));
      await rm(temp, { recursive: true, force: true });
    }
  }, 70_000);
});
