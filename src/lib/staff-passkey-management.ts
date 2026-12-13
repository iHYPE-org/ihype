import { adminAuth } from '@/lib/auth';
import { db } from '@/lib/db';

export async function mayManageAccountPasskeys(userId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user) return false;
  if (user.role !== 'ADMIN') return true;
  const staff = await adminAuth();
  return staff?.user?.id === userId;
}
