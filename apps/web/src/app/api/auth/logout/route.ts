import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';

// Kept for existing callers (useAuth().logout). Ends the Better Auth session.
export async function POST() {
  try {
    await auth.api.signOut({ headers: await headers() });
  } catch {
    // No active session: logging out is still a success
  }
  return NextResponse.json({ success: true, message: 'Logged out successfully' });
}
