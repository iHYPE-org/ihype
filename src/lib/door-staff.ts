import type { Session } from 'next-auth';
import { db } from '@/lib/db';
import { canWorkTheDoor, type DoorShow } from '@/lib/door-access';

type StaffShow = DoorShow & { id: string; venueProfileId?: string | null; isTicketed?: boolean; status?: string };
export function canManageDoorStaff(session: Session | null | undefined, show: StaffShow): boolean {
  return Boolean(session?.user?.id && show.venueProfileId && show.isTicketed && show.status !== 'CANCELED' && show.venueProfile?.ownerId === session.user.id);
}

export async function doorAccess(session: Session | null | undefined, show: StaffShow): Promise<'organizer' | 'staff' | null> {
  if (canWorkTheDoor(session, show)) return 'organizer';
  if (!session?.user?.id || !show.venueProfileId || !show.isTicketed || show.status === 'CANCELED' || !show.venueProfile?.ownerId) return null;
  const grant = await db.doorScannerGrant.findFirst({
    where: { showId: show.id, userId: session.user.id, venueProfileId: show.venueProfileId, venueOwnerId: show.venueProfile.ownerId },
    select: { id: true },
  });
  return grant ? 'staff' : null;
}
