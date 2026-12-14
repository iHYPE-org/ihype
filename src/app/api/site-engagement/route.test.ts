import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SITE_CONFIG } from '@/lib/profile-site';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  limit: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ db: {
  profile: { findUnique: mocks.findUnique },
  profileWebsiteEngagement: { upsert: mocks.upsert },
} }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: mocks.limit, rateLimitKey: vi.fn() }));
vi.mock('@/lib/runtime-flags', () => ({ shouldHideDemoContent: () => false, isDemoUser: () => false }));

import { POST } from './route';

const profileId = 'cartist123456789012345678';
const profile = {
  type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED',
  siteConfig: { ...DEFAULT_SITE_CONFIG, published: true },
};

function record(event: string, origin = 'https://ihype.org') {
  return POST(new Request('https://ihype.org/api/site-engagement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin },
    body: JSON.stringify({ profileId, event }),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.limit.mockResolvedValue({ allowed: true });
  mocks.findUnique.mockResolvedValue(profile);
  mocks.upsert.mockResolvedValue({});
});

describe('public website engagement', () => {
  it.each([
    ['view', 1, 0, 0],
    ['share-visit', 1, 1, 0],
    ['primary-click', 0, 0, 1],
  ])('counts %s with atomic increments', async (event, views, shares, primary) => {
    expect((await record(event)).status).toBe(204);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { profileId },
      create: { profileId, pageViews: views, shareCardClicks: shares, primaryButtonClicks: primary },
      update: {
        pageViews: { increment: views },
        shareCardClicks: { increment: shares },
        primaryButtonClicks: { increment: primary },
      },
    });
  });

  it('rejects cross-origin, rate-limited, and malformed events', async () => {
    expect((await record('view', 'https://example.org')).status).toBe(403);
    expect((await record('recommendation')).status).toBe(400);
    mocks.limit.mockResolvedValueOnce({ allowed: false });
    expect((await record('view')).status).toBe(429);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('excludes drafts, private profiles, and disabled hero buttons', async () => {
    mocks.findUnique.mockResolvedValueOnce({ ...profile, siteConfig: { ...DEFAULT_SITE_CONFIG, draft: profile.siteConfig } });
    expect((await record('view')).status).toBe(404);
    mocks.findUnique.mockResolvedValueOnce({ ...profile, discoverable: false });
    expect((await record('view')).status).toBe(404);
    mocks.findUnique.mockResolvedValueOnce({ ...profile, siteConfig: { ...profile.siteConfig, primaryAction: 'none' } });
    expect((await record('primary-click')).status).toBe(404);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});
