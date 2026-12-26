import type { Prisma } from '@prisma/client';
import { releasedMediaWhere } from '@/lib/media-release';
import { isPublicSiteEligible } from '@/lib/profile-site';
import { demoUserEmails, isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';

export const publicArtistMediaProfileSelect = {
  type: true, discoverable: true, verificationStatus: true,
  owner: { select: { email: true, username: true } },
} as const;
export function publicArtistMediaProfileWhere(): Prisma.ProfileWhereInput {
  // A verified passkey-only owner has no email, which is not evidence that
  // the account is a demo. The exact username is checked after the query.
  return {
    type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true,
    ...(shouldHideDemoContent() ? { OR: [
      { owner: { email: null } }, { owner: { email: { notIn: demoUserEmails } } },
    ] } : {}),
  };
}
export function canReadPublicArtistMedia(profile: {
  type: string; discoverable: boolean; verificationStatus: string;
  owner: { email: string | null; username: string | null };
}) {
  return profile.type === 'ARTIST' && isPublicSiteEligible(profile)
    && (!shouldHideDemoContent() || !isDemoUser(profile.owner));
}
/** A released track has its own public publishing decision. The legacy
 * external embed can show it independently of a published microsite. Website
 * and visitor catalog contexts impose their own stricter site visibility. */
export function publicPlayableMediaWhere(now = new Date()): Prisma.ArtistMediaAssetWhereInput {
  return {
    mimeType: { startsWith: 'audio/' },
    profile: { is: publicArtistMediaProfileWhere() },
    AND: [releasedMediaWhere(now), { OR: [
      { storageUrl: { not: null, notIn: [''] } },
      { fileDataBase64: { not: null, notIn: [''] } },
    ] }],
  };
}
