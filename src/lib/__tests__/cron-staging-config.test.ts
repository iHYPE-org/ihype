import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('inert staging cron configuration', () => {
  it('stays isolated and has no scheduled triggers or resource bindings', () => {
    // Parse TOML rather than matching text so tables and arrays cannot evade
    // these checks. The Ubuntu CI runner supplies Python 3.11+.
    const script = [
      'import json, tomllib',
      'with open("wrangler.cron-staging.toml", "rb") as f:',
      '    print(json.dumps(tomllib.load(f)))',
    ].join('\n');
    const config = JSON.parse(execFileSync('python3', ['-c', script], { encoding: 'utf8' })) as Record<string, unknown>;
    expect(config.name).toBe('ihype-cron-staging');
    expect(config.main).toBe('workers/cron.ts');
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.vars).toEqual({ APP_BASE_URL: 'https://staging.ihype.org' });
    expect(Object.keys(config).sort()).toEqual([
      'compatibility_date', 'main', 'name', 'preview_urls', 'vars', 'workers_dev',
    ]);
  });
});
