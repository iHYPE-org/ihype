import { notFound, redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { DOOR_SHOW_SELECT } from '@/lib/door-access';
import { canManageDoorStaff } from '@/lib/door-staff';
import { DoorStaffManager } from '@/components/door/DoorStaffManager';

export const dynamic = 'force-dynamic';

export default async function DoorStaffPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const session = await auth();
  if (!session?.user?.id) redirect(`/login?callbackUrl=/app/me/shows/${encodeURIComponent(slug)}/scan/staff`);
  const show = await db.show.findUnique({ where: { slug }, select: DOOR_SHOW_SELECT });
  if (!show || !canManageDoorStaff(session, show)) return notFound();
  const grants = await db.doorScannerGrant.findMany({
    where: { showId: show.id, venueProfileId: show.venueProfileId!, venueOwnerId: session.user.id },
    select: { id: true, user: { select: { username: true } } },
    orderBy: { createdAt: 'desc' },
  });
  return <DoorStaffManager showId={show.id} slug={slug} title={show.title} grants={grants} />;
}
