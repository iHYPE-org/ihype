import { NextResponse } from 'next/server';

/** Legacy clients can find the public registration page without entering an access queue. */
export async function POST() {
  return NextResponse.json(
    { error: 'Registration is open. Create your free account at /register.', registrationPath: '/register' },
    { status: 410 },
  );
}
