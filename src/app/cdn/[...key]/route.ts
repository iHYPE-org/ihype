import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { isMediaReleased } from '@/lib/media-release';
import { canReadPublicArtistMedia, publicArtistMediaProfileSelect } from '@/lib/public-media-access';
import { isPublicCdnKey, readMediaBucket, serveR2Object, type R2ObjectLike } from '@/lib/r2-object-response';

export const dynamic = 'force-dynamic';
const noStore = 'private, no-store, no-transform';
const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': noStore } });
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// Old artist audio URLs remain usable, but the key is no longer a public
// credential. Match the exact stored key under its indexed profile, and
// re-check eligibility on every full or partial response. Art retains its
// distinct public image namespace; other established prefixes are unchanged.
async function canReadArtistAudio(key: string, profileId: string) {
  const asset = await db.artistMediaAsset.findFirst({
    where: { profileId, storageKey: key, mimeType: { startsWith: 'audio/' } },
    select: {
      isPublished: true, publishAt: true,
      profile: { select: { ownerId: true, ...publicArtistMediaProfileSelect } },
    },
  });
  if (!asset) return false;
  if (isMediaReleased(asset) && canReadPublicArtistMedia(asset.profile)) return true;
  const session = await auth();
  return !!session?.user?.id && session.user.id === asset.profile.ownerId;
}

function baseHeaders(object: Partial<R2ObjectLike>, protectedAudio: boolean): Record<string, string> {
  return {
    'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': protectedAudio ? noStore : 'public, max-age=31536000, immutable',
    ...(object.httpEtag ? { ETag: object.httpEtag } : {}),
  };
}

export async function GET(request: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: segments } = await params;
  let key: string;
  try { key = segments.map(segment => decodeURIComponent(segment)).join('/'); }
  catch { return notFound(); }
  if (!isPublicCdnKey(key)) return notFound();
  const pieces = key.split('/');
  const artistMedia = pieces[0] === 'artist-media';
  const artwork = artistMedia && pieces.length === 4 && pieces[2] === 'artwork' && /\.(?:jpe?g|png|gif|webp)$/i.test(pieces[3]);
  const protectedAudio = artistMedia && !artwork;
  if (protectedAudio) {
    if (pieces.length < 3 || !pieces[1] || pieces.some(piece => !piece)) return notFound();
    try { if (!await canReadArtistAudio(key, pieces[1])) return notFound(); }
    catch { return new Response('Media temporarily unavailable', { status: 503, headers: { 'Cache-Control': noStore } }); }
  }
  const bucket = readMediaBucket();
  if (!bucket) return notFound();
  // An image path must not become another route to an audio object.
  const validated = artwork ? {
    async get(k: string, options?: { range?: { offset: number; length: number } }) {
      const object = await bucket.get(k, options);
      if (!object || !imageTypes.has(object.httpMetadata?.contentType ?? '')) {
        await object?.body?.cancel().catch(() => undefined);
        return null;
      }
      return object;
    },
    ...(bucket.head ? { async head(k: string) {
      const object = await bucket.head!(k);
      return object && imageTypes.has(object.httpMetadata?.contentType ?? '') ? object : null;
    } } : {}),
  } : bucket;
  if (request.method === 'HEAD' && validated.head) {
    const object = await validated.head(key).catch(() => null);
    if (!object) return notFound();
    return new Response(null, { headers: { ...baseHeaders(object, protectedAudio), ...(typeof object.size === 'number' ? { 'Content-Length': String(object.size) } : {}) } });
  }
  const response = await serveR2Object(validated, key, request.method === 'HEAD' ? null : request.headers.get('range'), object => baseHeaders(object, protectedAudio));
  if (protectedAudio) response.headers.set('Cache-Control', noStore);
  return response;
}

// HEAD has the same authorization boundary. Never return any body.
export async function HEAD(request: Request, context: { params: Promise<{ key: string[] }> }) {
  const response = await GET(request, context);
  await response.body?.cancel().catch(() => undefined);
  return new Response(null, { status: response.status, headers: response.headers });
}
