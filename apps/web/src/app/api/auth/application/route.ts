/**
 * What the application form needs (public; ONB-2, ONB-6, BEY-6): for the applicant's country and
 * partner type, whether applications are accepted (also by the country of their address), the
 * agreements to accept (newest published text), the built-in fields staff switched on and the
 * programme's questions for that country and type. Limited per IP.
 */
import { applicationAgreements, resolveProfile } from '@fb/engine';
import { countryName, isCountry } from '@fb/shared/compliance';
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { workInBrand } from '@/lib/current-brand';
import { limitByIp } from '@/lib/limits';
import { prisma } from '@/lib/prisma';
import { requestCountry, signupForm } from '@/lib/signup';

export async function GET(request: NextRequest) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const limited = await limitByIp(request, 'joinCheck');
  if (limited) return limited;
  const q = request.nextUrl.searchParams;
  const raw = (q.get('country') ?? '').toUpperCase();
  const country = isCountry(raw) ? raw : null;
  const partnerType = q.get('type') === 'COMPANY' ? 'COMPANY' : 'INDIVIDUAL';
  const ipCountry = requestCountry(request);
  const [{ blocked, agreements }, form, ipProfile] = await Promise.all([
    applicationAgreements(prisma, brandNow(), country, partnerType),
    signupForm(country, partnerType),
    ipCountry && ipCountry !== country ? resolveProfile(prisma, brandNow(), ipCountry) : null,
  ]);
  const refused = (country && blocked) || !!ipProfile?.blockSignups;
  return NextResponse.json({
    country,
    // The country by the applicant's address, to start the form with
    suggestedCountry: ipCountry,
    blocked: refused,
    ...(refused && {
      message: `We can’t accept partners from ${countryName((country && blocked ? country : ipCountry) as string)} at the moment.`,
    }),
    agreements,
    fields: form.fields,
    questions: form.questions.map(({ countries: _c, appliesTo: _a, ...q }) => q),
  });
}
