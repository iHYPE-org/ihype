import { db } from '@/lib/db';
import { releasedMediaWhere } from '@/lib/media-release';
import { canReadPublicArtistMedia, publicArtistMediaProfileSelect, publicArtistMediaProfileWhere } from '@/lib/public-media-access';

type SavedTrack = {
  mediaId: string; title: string; artistName: string; url: string;
  artistProfileSlug: string | null; artworkUrl: string | null;
};
type CanonicalSavedTrack = SavedTrack & { assetId: string };

// Only catalog identity is accepted. Legacy row IDs and hex IDs both resolve
// to the same current public released track. Metadata-only eligible rows can
// retain a harmless unavailable display, but never a player URL.
export async function readSavedMedia(ids: readonly string[]) {
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 128))];
  const result = new Map<string, CanonicalSavedTrack>();
  if (!unique.length) return result;
  for (let offset = 0; offset < unique.length; offset += 500) {
    const batch = unique.slice(offset, offset + 500);
    const assets = await db.artistMediaAsset.findMany({
      where: {
        ...releasedMediaWhere(),
        mimeType: { startsWith: 'audio/' },
        profile: { is: publicArtistMediaProfileWhere() },
        AND: [{ OR: [{ id: { in: batch } }, { hexId: { in: batch } }] }],
      },
      select: {
        id: true, hexId: true, title: true, storageUrl: true, fileSizeBytes: true,
        storageProvider: true, artworkUrl: true,
        album: { select: { artworkUrl: true } },
        profile: { select: { ...publicArtistMediaProfileSelect, name: true, slug: true } },
      },
    });
    const inlineIds = assets.filter(a => !a.storageUrl?.trim() && a.storageProvider === 'database' && a.fileSizeBytes > 0).map(a => a.id);
    const inline = new Set(inlineIds.length ? (await db.artistMediaAsset.findMany({ where: { id: { in: inlineIds }, fileDataBase64: { not: null, notIn: [''] } }, select: { id: true } })).map(a => a.id) : []);
    for (const asset of assets) {
      if (!canReadPublicArtistMedia(asset.profile)) continue;
      // Database storage currently writes size and provider with the bytes;
      // don't select a full base64 audio upload just for this metadata listing.
      const playable = !!asset.storageUrl?.trim() || inline.has(asset.id);
      const row: CanonicalSavedTrack = {
        assetId: asset.id, mediaId: asset.hexId, title: asset.title,
        artistName: asset.profile.name, artistProfileSlug: asset.profile.slug,
        url: playable ? `/api/media/${encodeURIComponent(asset.hexId)}` : '',
        artworkUrl: asset.artworkUrl ?? asset.album?.artworkUrl ?? null,
      };
      result.set(asset.id, row); result.set(asset.hexId, row);
    }
  }
  return result;
}

export async function resolveSavedMedia(id: string) {
  const asset = (await readSavedMedia([id])).get(id);
  return asset?.url ? asset : null;
}

export function savedMediaFields(asset: CanonicalSavedTrack): SavedTrack {
  const { assetId: _assetId, ...fields } = asset;
  return fields;
}

export function rehydrateSavedMedia<T extends { mediaId: string }>(rows: readonly T[], media: ReadonlyMap<string, CanonicalSavedTrack>) {
  return rows.flatMap(row => {
    const current = media.get(row.mediaId);
    return current ? [{ ...row, ...savedMediaFields(current) }] : [];
  });
}
