import { redirect } from 'next/navigation';
import { signedInHome } from '@/lib/signed-in-home';
import LoginScreen from './login-form';

/** The sign-in page; someone still signed in goes on to their home (or the page they asked for). */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = typeof params.next === 'string' ? params.next : null;
  if (params.refused !== 'address') {
    const home = await signedInHome(next);
    if (home) redirect(home);
  }
  return <LoginScreen />;
}
