import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `/admin`'s feature-flag block reads a positional `Promise.all`, so a new flag
 * has to be added in BOTH the destructuring and the await list or every flag
 * after it silently shifts by one — the "Invite-only signup" pill would then be
 * reporting some other switch's state, which is the worst possible failure for
 * a board whose entire job is telling an operator which doors are open. Adding
 * this flag nearly did exactly that.
 */
describe('admin feature flag wiring', () => {
  const source = readFileSync(join(process.cwd(), 'src/app/admin/page.tsx'), 'utf8').replaceAll('\r\n', '\n');

  // Anchored on the destructuring, which appears once — `] = await
  // Promise.all([` alone does not, and matching the first one reads a
  // different block entirely.
  const start = source.indexOf('  const [\n    databaseMediaFallbackEnabled');
  const flagAwait = source.slice(start, source.indexOf('\n  ]);', start));
  const [namesBlock, callsBlock] = flagAwait.split('] = await Promise.all([');

  it('destructures exactly as many names as it awaits', () => {
    expect(start).toBeGreaterThan(-1);
    const names = namesBlock.split('\n').filter((line) => /^\s{4}\w+,$/.test(line));
    const calls = callsBlock.split('\n').filter((line) => /^\s{4}\S.*\(.*\),$/.test(line));
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBe(calls.length);
  });

  it('renders a toggle for every flag the API will accept', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/admin/flags/route.ts'), 'utf8');
    const allowedBlock = route.slice(
      route.indexOf('const ALLOWED_FLAGS'),
      route.indexOf(']);', route.indexOf('const ALLOWED_FLAGS')),
    );
    const allowed = [...allowedBlock.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(allowed).not.toContain('invite_code_sharing');
    expect(allowed).not.toContain('invite_only_signup');
    expect(allowed).toContain('registrations_enabled');
    const listStart = source.indexOf('  const featureFlags = [');
    const flagList = source.slice(listStart, source.indexOf('\n  ];', listStart));
    for (const flag of allowed) {
      expect(flagList, `no /admin toggle for ${flag}`).toContain(`key: '${flag}'`);
    }
  });
});
