import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

const log = logger('branding');

export async function GET(_request: NextRequest) {
  try {
    const settings = await prisma.programSettings.findFirst({
      select: {
        companyName: true,
        companyLogo: true,
        brandBackgroundColor: true,
        brandButtonColor: true,
        brandTextColor: true,
      },
    });

    return NextResponse.json({
      success: true,
      settings: settings || {},
    });
  } catch (error) {
    log.error('Failed to fetch branding', error);
    return NextResponse.json({
      success: true,
      settings: {},
    });
  }
}
