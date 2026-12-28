import { LoginScreen } from '@/components/AuthScreens';
import { publicListenReturnPath } from '@/lib/public-listen-paths';
import { loginLinkErrorFromCode } from '@/lib/login-link-error';

export const metadata = {
  title: 'Sign in',
  robots: { index: false, follow: false }
};

export default async function LoginPage({
  searchParams
}: {
  searchParams?: Promise<{ identifier?: string; registered?: string; error?: string; callbackUrl?: string }>;
}) {
  const resolvedSearchParams = searchParams ? await searchParams : {};

  return (
    <LoginScreen
      initialCallback={publicListenReturnPath(resolvedSearchParams.callbackUrl)}
      initialIdentifier={resolvedSearchParams.identifier}
      justRegistered={resolvedSearchParams.registered === '1'}
      linkError={loginLinkErrorFromCode(resolvedSearchParams.error)}
    />
  );
}
