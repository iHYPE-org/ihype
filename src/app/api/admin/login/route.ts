import { getPasskeySignIn, postPasskeySignIn } from '@/lib/passkey-signin';

export const GET = (request: Request) => getPasskeySignIn(request, true);
export const POST = (request: Request) => postPasskeySignIn(request, true);
