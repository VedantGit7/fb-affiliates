// Better Auth endpoints: /api/auth/sign-in/email, /api/auth/two-factor/*, /api/auth/email-otp/* and others.
// The explicit routes next to this one (me, register, logout) take precedence.
import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '@/lib/auth';

export const { GET, POST } = toNextJsHandler(auth);
