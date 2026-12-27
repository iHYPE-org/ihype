import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The /cdn route's own behaviour, against a fake R2 bucket.
 *
 * `http-range.test.ts` covers the parser; this covers what the ROUTE does
 * with it — which status it answers, which headers it sets, and how many
 * times it reads the bucket. That gap is not theoretical: walk item 42's
 * first run failed on a header this layer never controlled, and a unit test
 * at this level is where that belongs, because it costs a second rather than
 * a seven-minute CI round trip.
 */

const bindings: Record<string, unknown> = {};
const { findFirst, auth } = vi.hoisted(() => ({ findFirst: vi.fn(), auth: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { artistMediaAsset: { findFirst } } }));
vi.mock('@/lib/auth', () => ({ auth }));
vi.mock('@/lib/runtime-flags', () => ({ demoUserEmails: [], shouldHideDemoContent: () => false, isDemoUser: () => false }));
const eligible = { isPublished: true, publishAt: null, profile: { ownerId: 'owner', type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true, owner: { email: null, username: null } } };
vi.mock('@/lib/runtime-env', () => ({
  readRuntimeBinding: (name: string) => bindings[name],
}));

const BYTES = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 251));

function fakeBucket() {
  const calls: string[] = [];
  return {
    calls,
    async head(key: string) {
      calls.push(`head:${key}`);
      return { size: BYTES.length, httpMetadata: { contentType: 'audio/mpeg' }, httpEtag: '"abc"' };
    },
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      calls.push(options?.range ? `get:${options.range.offset}+${options.range.length}` : `get:${key}`);
      const slice = options?.range
        ? BYTES.slice(options.range.offset, options.range.offset + options.range.length)
        : BYTES;
      return {
        body: new Blob([slice]).stream(),
        size: BYTES.length,
        httpMetadata: { contentType: 'audio/mpeg' },
        httpEtag: '"abc"',
      };
    },
  };
}

const KEY = 'artist-media/abc/0x123/track.mp3';

async function call(range?: string) {
  const { GET } = await import('@/app/cdn/[...key]/route');
  return GET(
    new Request(`https://ihype.org/cdn/${KEY}`, range ? { headers: { range } } : undefined),
    { params: Promise.resolve({ key: KEY.split('/') }) },
  );
}

describe('/cdn byte ranges', () => {
  let bucket: ReturnType<typeof fakeBucket>;
  beforeEach(() => {
    bucket = fakeBucket();
    bindings.R2 = bucket;
    findFirst.mockReset().mockResolvedValue(eligible);
    auth.mockReset().mockResolvedValue(null);
  });

  it('advertises Accept-Ranges on the whole object, or no player will ever ask', async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('cache-control')).toBe('private, no-store, no-transform');
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId: 'abc', storageKey: KEY, mimeType: { startsWith: 'audio/' } } }));
    expect(bucket.calls).toEqual([`get:${KEY}`]);
  });

  it('answers an opening probe with 206 and the total in Content-Range', async () => {
    const response = await call('bytes=0-3');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-3/1000');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(0, 4));
  });

  it('reads a suffix range from the END', async () => {
    const response = await call('bytes=-4');
    expect(response.headers.get('content-range')).toBe('bytes 996-999/1000');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(996));
  });

  it('answers 416 past the end, naming the size', async () => {
    const response = await call('bytes=5000-6000');
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */1000');
  });

  it('takes the size from head(), never by fetching a body to throw away', async () => {
    await call('bytes=0-3');
    expect(bucket.calls).toEqual(['head:' + KEY, 'get:0+4']);
  });

  it('serves the whole object for a header it cannot parse', async () => {
    const response = await call('bytes=abc-def');
    expect(response.status).toBe(200);
  });

  it('still serves the object when the binding has no head()', async () => {
    // A degraded binding must cost the seek, never the audio.
    bindings.R2 = { get: bucket.get };
    const response = await call('bytes=0-3');
    expect(response.status).toBe(200);
  });


  it.each([
    ['held', { ...eligible, isPublished: false }],
    ['scheduled', { ...eligible, publishAt: new Date(Date.now() + 60000) }],
    ['private', { ...eligible, profile: { ...eligible.profile, discoverable: false } }],
    ['unverified', { ...eligible, profile: { ...eligible.profile, verificationStatus: 'PENDING' } }],
    ['deleted', null],
  ])('denies the same legacy key after %s without touching stored bytes', async (_reason, asset) => {
    findFirst.mockResolvedValue(asset);
    const response = await call('bytes=0-3');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(bucket.calls).toEqual([]);
  });

  it('preserves owner preview of a held track, never caches it', async () => {
    findFirst.mockResolvedValue({ ...eligible, isPublished: false });
    auth.mockResolvedValue({ user: { id: 'owner' } });
    const response = await call('bytes=0-3');
    expect(response.status).toBe(206);
    expect(response.headers.get('cache-control')).toContain('no-store');
    auth.mockResolvedValue({ user: { id: 'stranger' } });
    expect((await call()).status).toBe(404);
  });

  it('authorizes HEAD and reads only metadata, not audio bytes', async () => {
    const { HEAD } = await import('@/app/cdn/[...key]/route');
    const req = new Request('https://ihype.org/cdn/' + KEY, { method: 'HEAD' });
    const ctx = { params: Promise.resolve({ key: KEY.split('/') }) };
    const response = await HEAD(req, ctx);
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(bucket.calls).toEqual(['head:' + KEY]);
    findFirst.mockResolvedValue(null);
    expect((await HEAD(req, ctx)).status).toBe(404);
  });

  it('404s a key outside the public prefixes', async () => {
    const { GET } = await import('@/app/cdn/[...key]/route');
    const response = await GET(
      new Request('https://ihype.org/cdn/verification/secret.pdf'),
      { params: Promise.resolve({ key: ['verification', 'secret.pdf'] }) },
    );
    expect(response.status).toBe(404);
  });
});
