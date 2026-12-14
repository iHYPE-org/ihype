import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SITE_CONFIG } from '@/lib/profile-site';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  content: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/db', () => ({ db: { profile: { findUnique: mocks.findUnique } } }));
vi.mock('@/lib/profile-site-content', () => ({ readProfileSiteContent: mocks.content }));
vi.mock('@/lib/i18n/server', () => ({ getLocale: async () => 'en' }));
vi.mock('@/lib/runtime-flags', () => ({ shouldHideDemoContent: () => false, isDemoUser: () => false }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('Page not found'); } }));

import ProfileSite, { generateMetadata } from './page';

const profile = {
  id: 'artist-1', slug: 'artist', name: 'Artist', type: 'ARTIST', ownerId: 'owner-1',
  discoverable: true, verificationStatus: 'VERIFIED', hypeCount: 12,
  owner: { email: 'artist@example.com', username: 'artist' },
  siteConfig: { ...DEFAULT_SITE_CONFIG, published: true, tagline: 'Live tagline',
    draft: { ...DEFAULT_SITE_CONFIG, tagline: 'Private tagline', contactUrl: 'https://example.com/booking',
      sections: { ...DEFAULT_SITE_CONFIG.sections, hype: true, request: true, contact: true } } },
};

const publicProps = { params: Promise.resolve({ slug: profile.slug }) };
const previewProps = { ...publicProps, searchParams: Promise.resolve({ preview: 'draft' }) };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findUnique.mockResolvedValue(profile);
  mocks.content.mockResolvedValue({ events: [], tracks: [], videos: [], release: null });
});

describe('private site preview', () => {
  it('never shows a saved draft on the public URL', async () => {
    const markup = renderToStaticMarkup(await ProfileSite(publicProps));
    expect(markup).toContain('Live tagline');
    expect(markup).not.toContain('Private tagline');
  });

  it('shows the draft to its owner with signed-out actions and no metadata disclosures', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'owner-1' } });
    const markup = renderToStaticMarkup(await ProfileSite(previewProps));
    expect(markup).toContain('Private tagline');
    expect(markup).toContain('Sign in to Hype');
    expect(markup).toContain('Sign in to recommend');
    expect(markup).toContain('https://example.com/booking');
    expect(await generateMetadata(previewProps)).toMatchObject({ robots: { index: false, follow: false } });
  });

  it('simulates a signed-in creator with disabled actions on the private preview only', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'owner-1' } });
    const props = { ...publicProps, searchParams: Promise.resolve({ preview: 'draft', audience: 'creator' }) };
    const markup = renderToStaticMarkup(await ProfileSite(props));
    expect(markup).toContain('Use Recommend to suggest a booking.');
    expect(markup).toContain('disabled="">Find a venue');
    expect(markup).not.toContain('Sign in to Hype');
    const liveMarkup = renderToStaticMarkup(await ProfileSite({
      ...publicProps, searchParams: Promise.resolve({ audience: 'creator' }),
    }));
    expect(liveMarkup).not.toContain('Use Recommend to suggest a booking.');
  });

  it('renders a single primary action and the saved compact layout', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'owner-1' } });
    mocks.findUnique.mockResolvedValue({ ...profile, siteConfig: { ...profile.siteConfig, draft: {
      ...profile.siteConfig.draft, heroLayout: 'compact', primaryAction: 'contact',
      links: [{ label: 'Listen elsewhere', url: 'https://example.com' }], moduleLayouts: { links: 'text' },
    } } });
    const markup = renderToStaticMarkup(await ProfileSite(previewProps));
    const header = markup.match(/<header[^>]*class="ih-site-hero"[\s\S]+?<\/header>/)?.[0] ?? '';
    expect(header).toContain('data-layout="compact"');
    expect(header.match(/class="ih-site-button"/g)).toHaveLength(1);
    expect(header).toContain('https://example.com/booking');
    expect(markup).toContain('<summary>Sections</summary>');
    expect(markup).toContain('class="ih-site-external-links" data-layout="text"');
  });

  it('uses the live share card on social platforms without exposing draft graphics', async () => {
    const image = 'aabbccdd-1234-4567-89ab-aabbccddeeff.webp';
    mocks.findUnique.mockResolvedValue({ ...profile, siteConfig: { ...profile.siteConfig,
      shareTitle: 'Artist EPK', shareDescription: 'Live site card', backgroundImages: { share: image },
      draft: { ...profile.siteConfig.draft, shareTitle: 'Private release' },
    } });
    const metadata = await generateMetadata(publicProps);
    expect(metadata.openGraph).toMatchObject({
      title: 'Artist EPK', description: 'Live site card',
      images: [{ url: `/cdn/profile/artist-1/site-backgrounds/${image}` }],
    });
    expect(metadata.twitter).toMatchObject({ title: 'Artist EPK', card: 'summary_large_image' });
    expect(await generateMetadata(previewProps)).not.toHaveProperty('openGraph');
  });

  it('rejects signed-out viewers and other members', async () => {
    mocks.auth.mockResolvedValueOnce(null).mockResolvedValueOnce({ user: { id: 'other' } });
    await expect(ProfileSite(previewProps)).rejects.toThrow('Page not found');
    await expect(ProfileSite(previewProps)).rejects.toThrow('Page not found');
    expect(mocks.content).not.toHaveBeenCalled();
  });
});
