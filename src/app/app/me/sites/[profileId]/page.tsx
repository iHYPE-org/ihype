import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { canManageOwnedResource } from '@/lib/permissions';
import { ProfileSiteBuilder } from '@/components/ProfileSiteBuilder';
import '@/app/site/[slug]/site.css';
import './site-builder.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Website + Video · iHYPE', robots: { index: false, follow: false } };

export default async function ArtistVenueSiteCreator({
  params,
}: { params: Promise<{ profileId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) redirect('/login?callbackUrl=/app/me/profiles');
  const { profileId } = await params;
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: { ownerId: true, type: true, owner: { select: { email: true, emailVerified: true } } },
  });
  if (!profile || !['ARTIST', 'VENUE'].includes(profile.type) || !canManageOwnedResource(session, profile.ownerId)) notFound();
  const profiles = await db.profile.findMany({
    where: { ownerId: profile.ownerId, type: { in: ['ARTIST', 'VENUE'] } },
    select: { id: true, name: true, type: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return <ProfileSiteBuilder key={profileId} profileId={profileId} profiles={profiles} fanMail={session.user.id === profile.ownerId ? { replyEmail: profile.owner.emailVerified ? profile.owner.email : null } : null} />;
}
