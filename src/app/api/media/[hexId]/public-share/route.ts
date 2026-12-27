import { auth } from '@/lib/auth';
import { readPublicListenSharePath } from '@/lib/public-listen';

const headers = { 'Cache-Control': 'private, no-store' };
/** Only a public visitor path, never a media source or private metadata. */
export async function GET(_request: Request, { params }: { params: Promise<{ hexId: string }> }) {
  if (!(await auth())?.user?.id) return Response.json({ path: null }, { status: 401, headers });
  const { hexId } = await params;
  const path = await readPublicListenSharePath(hexId).catch(() => null);
  return Response.json({ path }, { headers });
}
