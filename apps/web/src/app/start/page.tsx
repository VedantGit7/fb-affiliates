/** Where the installed app opens (BEY-16): the signed-in person's home, else sign-in. */
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';

export default async function StartPage() {
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  const role = (session?.user as { role?: string } | undefined)?.role;
  redirect(role === 'ADMIN' ? '/admin' : role ? '/affiliate' : '/login');
}
