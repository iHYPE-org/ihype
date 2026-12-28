import { db } from '@/lib/db';
import { serveMediaAsset } from '@/lib/media-response';
import { readPublicListenMedia } from '@/lib/public-listen';
import { canReadPublicArtistMedia, publicArtistMediaProfileSelect, publicPlayableMediaWhere } from '@/lib/public-media-access';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ hexId: string }> },
) {
  const { hexId } = await params;
  if (new URL(request.url).searchParams.get('source') === 'listen') {
    const asset = await readPublicListenMedia(hexId);
    if (!asset) return Response.json({ error: 'Media not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
    return serveMediaAsset(request, asset, { cacheControl: 'private, no-store' });
  }
  // The standalone embed intentionally does not require a published site;
  // the independently released audio still MUST be a verified public artist.
  if (!/^0x[a-f0-9]{1,128}$/i.test(hexId)) return Response.json({ error: 'Media not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  const asset = await db.artistMediaAsset.findFirst({
    where: { hexId, ...publicPlayableMediaWhere() },
    select: {
      originalFileName: true,
      mimeType: true,
      fileDataBase64: true,
      storageUrl: true,
      profile: { select: publicArtistMediaProfileSelect },
    },
  });
  if (!asset || !canReadPublicArtistMedia(asset.profile)) return Response.json({ error: 'Media not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });

  return serveMediaAsset(request, asset, {
    cacheControl: 'private, no-store',
  });
}
