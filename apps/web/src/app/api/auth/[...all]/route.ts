// Better Auth endpoints: /api/auth/sign-in/email, /api/auth/two-factor/*, /api/auth/email-otp/* and others.
// The explicit routes next to this one (me, register, logout) take precedence.
// Every sign-in step is also written to the sign-in record (6.71, lib/sign-in-watch).
import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '@/lib/auth';
import { watchSignIn } from '@/lib/sign-in-watch';

const handler = toNextJsHandler(auth);

export const GET = watchSignIn(handler.GET);
export const POST = watchSignIn(handler.POST);
