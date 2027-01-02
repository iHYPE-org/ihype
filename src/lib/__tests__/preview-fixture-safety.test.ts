import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { previewDatabaseUrl } from '../../../scripts/lib/preview-database-url.mjs';
import { demoUserEmails, getDemoCreatorExclusion, getDemoOwnerExclusion, isDemoUser, isReservedPlatformEmail } from '../runtime-flags';

describe('preview fixture safety', () => {
  const stage = 'rayldncrvaqvzygsdnjr';
  const prod = 'bjkabtzvgfshsrmjhrkx';
  it.each([
    'postgresql://u:p@localhost:55432/scratch',
    'postgres://u:p@127.0.0.1:5432/scratch?schema=public',
    'postgres://u:p@[::1]:5432/scratch',
    `postgresql://postgres:p@db.${stage}.supabase.co:5432/postgres?sslmode=require`,
    `postgresql://postgres.${stage}:p@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require`,
  ])('accepts an explicit scratch or staging target', (url) => expect(previewDatabaseUrl(url)).toBe(url));

  it.each([
    undefined, '', 'not a url', 'https://localhost/anything',
    `postgresql://postgres:p@db.${prod}.supabase.co:5432/postgres?sslmode=require`,
    `postgresql://postgres.${prod}:p@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require`,
    'postgresql://u:p@other.example.com:5432/scratch',
    'postgresql://u:p@localhost:5432/scratch?host=production.example.com',
    'postgresql://u:p@localhost:5432/scratch?port=1234',
    `postgresql://postgres:p@db.${stage}.supabase.co:5432/postgres`,
    `postgresql://postgres:p@db.${stage}.supabase.co:6543/postgres?sslmode=require`,
    `postgresql://postgres:p@db.${stage}.supabase.co:5432/postgres?sslmode=require&sslmode=disable`,
    `postgresql://postgres.${prod}:p@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require`,
    `postgresql://postgres:p@db.${stage}.supabase.co.evil.example:5432/postgres?sslmode=require`,
  ])('fails closed on unsafe or ambiguous targets', (url) => {
    expect(() => previewDatabaseUrl(url)).toThrow('permitted only');
  });

  it('checks the target before constructing the database adapter, for seed and removal', () => {
    const script = readFileSync('scripts/seed-preview-content.mjs', 'utf8');
    expect(script).toContain('previewDatabaseUrl(process.env.DATABASE_URL)');
    expect(script).toContain('new PrismaPg({ connectionString: databaseUrl() })');
    expect(script.indexOf('new PrismaPg({ connectionString: databaseUrl() })')).toBeLessThan(script.indexOf('if (REMOVE)'));
  });

  it('retires hosted production fixture workflows and guards all fixture scripts', () => {
    for (const name of ['seed-preview-content', 'seed-launch-content']) {
      const workflow = readFileSync(`.github/workflows/${name}.yml`, 'utf8');
      expect(workflow).toContain('Refuse production fixture writes');
      expect(workflow).not.toContain('secrets.');
      expect(workflow).not.toContain('prisma migrate');
    }
    for (const name of ['prisma/seed.ts', 'prisma/launch-seed.ts']) {
      const source = readFileSync(name, 'utf8');
      expect(source).toContain('const connectionString = previewDatabaseUrl(process.env.DATABASE_URL)');
      expect(source.indexOf('previewDatabaseUrl(process.env.DATABASE_URL)')).toBeLessThan(source.indexOf('const prisma = new PrismaClient'));
    }
  });

  it('keeps phone-only real owners eligible while excluding exact fixture accounts', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('FEATURE_ENABLE_DEMO_LOGINS', 'false');
    try {
      const predicate = { OR: [{ email: null }, { email: { notIn: demoUserEmails } }] };
      expect(getDemoOwnerExclusion()).toEqual({ owner: predicate });
      expect(getDemoCreatorExclusion()).toEqual({ creator: predicate });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('excludes preview creators at direct event pages and share images', () => {
    for (const path of ['src/app/shows/[slug]/page.tsx', 'src/app/app/shows/[slug]/page.tsx', 'src/app/shows/[slug]/opengraph-image.tsx']) {
      const source = readFileSync(path, 'utf8');
      expect(source).toContain('where: { slug, ...getDemoCreatorExclusion() }');
    }
  });
  
  it('classifies every deterministic preview owner, without marking normal users by slug', () => {
    const script = readFileSync('scripts/seed-preview-content.mjs', 'utf8');
    const slugs = [...script.matchAll(/\{ slug: '([^']+)', name:/g)].map((match) => match[1]);
    expect(slugs).toHaveLength(13);
    for (const slug of slugs) {
      const email = `${slug}@preview.ihype.org`;
      expect(demoUserEmails).toContain(email);
      expect(isDemoUser({ email: email.toUpperCase() })).toBe(true);
    }
    expect(isDemoUser({ email: 'real@example.com', username: 'preview-friend' })).toBe(false);
    expect(isReservedPlatformEmail('member@ihype.org')).toBe(false);
    expect(isReservedPlatformEmail('admin+staging-qa@ihype.org')).toBe(false);
    expect(isReservedPlatformEmail('member@preview.ihype.org')).toBe(true);
    expect(isReservedPlatformEmail('member@preview.ihype.org.example.com')).toBe(false);
  });
});
