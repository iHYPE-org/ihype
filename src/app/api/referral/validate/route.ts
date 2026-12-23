import { NextResponse } from 'next/server';
import { z } from 'zod';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { log } from '@/lib/logger';

const schema = z.object({ code: z.string().trim().min(1).max(80) });

/** Compatibility endpoint: public signup no longer requires an invite. */
export async function POST(request: Request) {
  try {
    const clientAddress = readClientAddress(request);
    const rateLimit = await consumeRateLimit(`referral-validate:${clientAddress}`, {
      limit: 20,
      windowMs: 15 * 60 * 1000,
      // Signup path, keyed per visitor and hit a few times ever, so its
      // Durable Object is cold on nearly every call — the same shape as the
      // auth buckets, which take 2500ms for the same reason. At the 1800ms
      // default it timed out 166 times (Sentry JAVASCRIPT-NEXTJS-3), each one
      // halving this visitor's limit during the one flow that lets them in.
      timeoutMs: 2500,
    });
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many attempts. Please wait a few minutes and try again.' },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
      );
    }

    schema.parse(await request.json());
    return NextResponse.json({ valid: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ valid: false, error: 'Enter a code to continue.' }, { status: 400 });
    }
    log.error('[referral-validate]', error instanceof Error ? error : null, 'Referral validation failed');
    return NextResponse.json({ valid: false, error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
