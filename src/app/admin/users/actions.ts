'use server';

import { revalidatePath } from 'next/cache';
import { forgetSessionUser } from '@/lib/session-user-cache';
import { adminAuth as auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { recordAuditEvent } from '@/lib/audit';
import { isAdminSession } from '@/lib/permissions';
import { requireRecentAdminReauth } from '@/lib/admin-confirmation';

async function requireAdmin() {
  const session = await auth();
  if (!isAdminSession(session) || !session?.user?.id) {
    throw new Error('Forbidden');
  }
  return session;
}

export async function suspendUserAction(formData: FormData) {
  const session = await requireAdmin();
  const userId = String(formData.get('userId') ?? '');
  if (!userId) return;

  // Increment userSecurityVersion to invalidate existing JWTs for the suspended user.
  await db.user.update({
    where: { id: userId },
    data: { userSecurityVersion: { increment: 1 } }
  });
  // This isolate's auth() memo must not go on admitting the token it just ended.
  forgetSessionUser(userId);

  await recordAuditEvent({
    actorUserId: session.user!.id!,
    action: 'admin_user_suspended',
    entityType: 'User',
    entityId: userId,
    metadata: { note: 'soft-suspend via admin console — userSecurityVersion incremented to invalidate tokens' }
  });

  revalidatePath('/admin/users');
}

export async function promoteToAdminAction(formData: FormData) {
  const session = await requireAdmin();
  const reauthed = await requireRecentAdminReauth(session.user!.id!);
  if (!reauthed) throw new Error('Recent re-authentication required.');
  const userId = String(formData.get('userId') ?? '');
  if (!userId) return;

  await db.user.update({ where: { id: userId }, data: { role: 'ADMIN' } });

  await recordAuditEvent({
    actorUserId: session.user!.id!,
    action: 'admin_user_promoted',
    entityType: 'User',
    entityId: userId,
    metadata: { newRole: 'ADMIN' }
  });

  revalidatePath('/admin/users');
}

/**
 * Clear a request off the queue — spam, a duplicate, or somebody being told no.
 *
 * This deletes the WORK ITEM, not the history: `POST /api/beta-access-request`
 * writes an append-only `AuditLog` row on every ask, and that row is untouched
 * here, so removing a request can never erase the fact that the person asked
 * or when. A second audit row records who cleared it and which address it was,
 * because "it disappeared from the list" is not an answer anyone can audit.
 *
 * Deliberately a delete rather than a DECLINED flip. The status exists for a
 * decision an operator wants to keep visible; most of what needs clearing off
 * this queue is a bot filling in a public form, and a growing wall of declined
 * spam is how a queue stops being read.
 */
export async function deleteAccessRequestAction(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get('requestId') ?? '');
  if (!id) return;

  const existing = await db.accessRequest.findUnique({
    where: { id },
    select: { email: true, status: true, inviteCode: true },
  });
  if (!existing) return;

  await db.accessRequest.delete({ where: { id } });

  await recordAuditEvent({
    actorUserId: session.user!.id!,
    action: 'access_request_deleted',
    entityType: 'AccessRequest',
    entityId: id,
    metadata: {
      email: existing.email,
      status: existing.status,
      // Recorded because deleting the row is the only remaining link between a
      // minted code and the person it was issued to. The code itself is NOT
      // revoked: it may already be in their inbox, and quietly killing an
      // invite somebody is holding is a worse failure than a stale row.
      inviteCode: existing.inviteCode,
    },
  });

  revalidatePath('/admin/users');
}
