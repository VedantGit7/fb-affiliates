import { redirect } from 'next/navigation';
import { signedInHome } from '@/lib/signed-in-home';

export default async function HomePage() {
  // Still signed in: straight to their home; otherwise the sign-in page
  redirect((await signedInHome()) ?? '/login');
}
