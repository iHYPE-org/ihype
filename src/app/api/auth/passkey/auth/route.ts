import { getPasskeySignIn, postPasskeySignIn } from '@/lib/passkey-signin';

export const GET = (request: Request) => getPasskeySignIn(request, false);
export const POST = (request: Request) => postPasskeySignIn(request, false);
