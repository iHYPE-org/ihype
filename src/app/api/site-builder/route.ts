import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { db, withDbRetry } from '@/lib/db';
import { canManageOwnedResource } from '@/lib/permissions';
import { isPublicSiteEligible, MAX_SITE_HISTORY, publishSiteSection, readSiteWorkspace, siteConfigSchema, siteHasChanges, siteSectionIds } from '@/lib/profile-site';
import { readProfileSiteContent } from '@/lib/profile-site-content';
import { consumeRateLimit } from '@/lib/rate-limit';
import { revokeProfileVideoPlayback, VIDEO_REVOKE_WARNING } from '@/lib/revoke-profile-videos';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Login required.' }, { status: 401 });
  const profileId = new URL(request.url).searchParams.get('profileId') ?? '';
  if (!profileId) return NextResponse.json({ error: 'Select an artist or venue.' }, { status: 400 });
  const profile = await withDbRetry(() => db.profile.findUnique({
    where: { id: profileId },
    select: { id: true, ownerId: true, slug: true, name: true, type: true, headline: true, bio: true, aboutContent: true, links: true, merchUrl: true, merchContent: true, heroImage: true, avatarImage: true, verificationStatus: true, discoverable: true, siteConfig: true, capacity: true, roomType: true, addressLine1: true, city: true, stateRegion: true, country: true, postalCode: true, hoursText: true },
  }));
  if (!profile || !['ARTIST', 'VENUE'].includes(profile.type)) {
    return NextResponse.json({ error: 'Artist or venue not found.' }, { status: 404 });
  }
  if (!canManageOwnedResource(session, profile.ownerId)) {
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  }
  const { ownerId: _ownerId, siteConfig, links: _links, ...identity } = profile;
  const workspace = readSiteWorkspace(siteConfig, profile.type, profile);
  const content = await readProfileSiteContent(profile, { shows: true, music: true, videos: false, release: true }, {
    editor: true, featuredShowId: workspace.draft.featuredShowId, featuredReleaseId: workspace.draft.featuredReleaseId,
  }).catch(() => null);
  return NextResponse.json({
    profile: identity,
    site: workspace.draft,
    revision: workspace.revision,
    hasPublished: workspace.hasPublished,
    canUndo: Boolean(workspace.live.published && workspace.previousLive),
    draftDiffers: siteHasChanges(workspace.draft, workspace.live),
    draftSavedAt: workspace.draftSavedAt ?? null,
    draftHistory: workspace.draftHistory.map(({ id, savedAt }) => ({ id, savedAt })),
    content,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

const patchSchema = z.object({
  profileId: z.string().min(1),
  site: siteConfigSchema.optional(),
  action: z.enum(['draft', 'publish', 'unpublish', 'restore', 'publish-section', 'undo', 'restore-version']).optional(),
  section: z.enum(siteSectionIds).optional(),
  versionId: z.string().uuid().optional(),
  revision: z.string().uuid().nullable().optional(),
}).strict().refine(body => body.action === 'publish-section' ? Boolean(body.site && body.section)
  : Boolean(body.site || body.action === 'unpublish' || body.action === 'restore' || body.action === 'undo' || (body.action === 'restore-version' && body.versionId)));

export async function PATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Login required.' }, { status: 401 });
  let body: z.infer<typeof patchSchema>;
  try { body = patchSchema.parse(await request.json()); }
  catch { return NextResponse.json({ error: 'Invalid website settings.' }, { status: 400 }); }

  const savingDraft = body.action === 'draft';
  const limit = await consumeRateLimit(`site-builder:${savingDraft ? 'draft:' : ''}${session.user.id}`, {
    limit: savingDraft ? 120 : 30, windowMs: savingDraft ? 10 * 60 * 1000 : 60 * 60 * 1000,
  });
  if (!limit.allowed) return NextResponse.json({ error: 'Too many updates. Try again later.' }, { status: 429 });
  const profile = await withDbRetry(() => db.profile.findUnique({
    where: { id: body.profileId },
    select: { id: true, slug: true, ownerId: true, type: true, verificationStatus: true, discoverable: true, siteConfig: true, links: true, heroImage: true },
  }));
  if (!profile || !['ARTIST', 'VENUE'].includes(profile.type)) {
    return NextResponse.json({ error: 'Artist or venue not found.' }, { status: 404 });
  }
  if (!canManageOwnedResource(session, profile.ownerId)) {
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  }
  const workspace = readSiteWorkspace(profile.siteConfig, profile.type, profile);
  const conflict = () => NextResponse.json({ error: 'This website changed in another tab. Reload the creator before saving.' }, { status: 409 });
  if (body.revision !== undefined && body.revision !== workspace.revision) return conflict();

  // Keep compatibility with clients that previously sent only a publication flag.
  const action = body.action ?? (body.site?.published ? 'publish' : 'unpublish');
  const publishing = action === 'publish' || action === 'publish-section' || action === 'undo';
  if (publishing && !isPublicSiteEligible(profile)) {
    return NextResponse.json({
      error: 'Publishing requires a verified, discoverable artist or venue profile.',
    }, { status: 403 });
  }
  if (action === 'restore' && !workspace.hasPublished) {
    return NextResponse.json({ error: 'There is no published version to restore.' }, { status: 409 });
  }

  if ((action === 'undo' || action === 'publish-section') && !workspace.live.published) {
    return NextResponse.json({ error: 'Publish the website first.' }, { status: 409 });
  }
  if (action === 'undo' && !workspace.previousLive) {
    return NextResponse.json({ error: 'There is no earlier publication to restore.' }, { status: 409 });
  }

  let live = { ...workspace.live, published: action !== 'unpublish' && workspace.live.published };
  if (action === 'publish' && body.site) live = { ...body.site, published: true };
  if (action === 'publish-section' && body.site && body.section) {
    live = publishSiteSection(workspace.live, body.site, body.section);
  }
  if (action === 'undo' && workspace.previousLive) live = workspace.previousLive;
  const previousLive = action === 'undo' || action === 'unpublish' ? undefined
    : publishing && (live.published !== workspace.live.published || siteHasChanges(live, workspace.live))
      ? workspace.live : workspace.previousLive;
  const selectedVersion = action === 'restore-version' ? workspace.draftHistory.find(item => item.id === body.versionId) : undefined;
  if (action === 'restore-version' && !selectedVersion) {
    return NextResponse.json({ error: 'That draft version is no longer available.' }, { status: 409 });
  }
  const draft = {
    ...(action === 'restore' ? workspace.live : selectedVersion?.site ?? body.site ?? workspace.draft),
    published: live.published,
  };
  const revision = crypto.randomUUID();
  const hasPublished = publishing || workspace.hasPublished;
  const changed = siteHasChanges(draft, workspace.draft);
  const draftSavedAt = changed || !workspace.draftSavedAt ? new Date().toISOString() : workspace.draftSavedAt;
  const draftHistory = changed && workspace.revision
    ? [{ id: workspace.revision, savedAt: workspace.draftSavedAt ?? draftSavedAt, site: workspace.draft }, ...workspace.draftHistory].slice(0, MAX_SITE_HISTORY)
    : workspace.draftHistory;
  // Compare and swap the whole JSON value. The same guard catches a concurrent
  // owner edit or account privacy reset even when it didn't carry a revision.
  const result = await withDbRetry(() => db.profile.updateMany({
    where: {
      id: profile.id,
      ownerId: profile.ownerId,
      siteConfig: { equals: profile.siteConfig ?? Prisma.DbNull },
      ...(publishing ? { discoverable: true, verificationStatus: 'VERIFIED' } : {}),
    },
    data: { siteConfig: { ...live, draft, revision, hasPublished, draftSavedAt, draftHistory, ...(previousLive ? { previousLive } : {}) } },
  }));
  if (!result.count) return conflict();

  let warning: string | null = null;
  if (action === 'unpublish' || (action === 'undo' && !live.published)) {
    try {
      const revoked = await revokeProfileVideoPlayback(profile.id);
      if (revoked.failed) warning = VIDEO_REVOKE_WARNING;
    } catch {
      warning = 'Your website is hidden, but video playback cleanup could not be checked. Retry Unpublish to revoke previously shared video links.';
    }
  }
  return NextResponse.json({
    ok: true,
    url: live.published ? `/site/${profile.slug}` : null,
    site: draft,
    revision,
    hasPublished,
    draftSavedAt,
    draftHistory: draftHistory.map(({ id, savedAt }) => ({ id, savedAt })),
    canUndo: Boolean(live.published && previousLive),
    draftDiffers: siteHasChanges(draft, live),
    ...(warning ? { warning } : {}),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

