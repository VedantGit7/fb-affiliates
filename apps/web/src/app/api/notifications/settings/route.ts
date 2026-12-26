/** The person's notification choices (in the app and as push), email language and push devices. */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { me, saveSettings, settingsSchema, settingsView } from '@/lib/notifications';

export async function GET(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  return NextResponse.json(await settingsView(m));
}

export async function PUT(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  const parsed = settingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid settings' },
      { status: 400 },
    );
  await saveSettings(m, parsed.data);
  return NextResponse.json(await settingsView(m));
}
