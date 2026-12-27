import { db } from '@/lib/db';

/** A handle for a member whose display name yields nothing legal — or none at
 *  all, which is the ordinary case now that a fan signup asks for no name. */
export function randomHandle() {
  return `user${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
}

/**
 * The first free handle at or after `base`.
 *
 * Derived handles collide constantly, because display names do: the SECOND
 * "Sarah Smith" to sign up used to be refused outright with "An account with
 * those credentials already exists" — naming a credential she was never asked
 * for and could not change (measured 2026-08-31: first 200, second 409). Only
 * a handle the member CHOSE should ever produce that error.
 *
 * One prefix query, then an in-memory scan, rather than a probe per candidate.
 * The stem is shortened so numbered variants of a maximum-length base are
 * still inside the result set. The unique constraint on User.username remains
 * the arbiter: two concurrent signups can still pick the same free name, and
 * callers must handle a P2002 on creation.
 */
export async function resolveAvailableUsername(base: string): Promise<string> {
  const MAX = 30;
  const stem = base.slice(0, 26);
  const rows = await db.user.findMany({
    where: { username: { startsWith: stem } },
    select: { username: true },
    take: 500,
  });
  const taken = new Set(rows.map((row) => row.username));
  if (!taken.has(base)) return base;

  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return randomHandle();
}

