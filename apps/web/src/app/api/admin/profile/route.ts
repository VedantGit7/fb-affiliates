import { normalisePhone, normaliseTelegram } from '@fb/shared/partners';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('profile');

/**
 * GET /api/admin/profile - Get admin profile
 */
export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;

  try {
    const userId = request.headers.get('x-user-id')!;

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return NextResponse.json({ success: false, error: 'User not found' }, { status: 401 });
    }

    // Return user profile (passwords are not stored on the user row)
    const userProfile = user;

    return NextResponse.json({
      success: true,
      user: userProfile,
    });
  } catch (error) {
    log.error('GET /api/admin/profile error', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch profile' }, { status: 500 });
  }
}

/**
 * PUT /api/admin/profile - Update admin profile
 */
async function handlePUT(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;

  try {
    const userId = request.headers.get('x-user-id')!;

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return NextResponse.json({ success: false, error: 'User not found' }, { status: 401 });
    }

    // Get update data from request
    const body = await request.json();
    const { name, profilePicture, telegram, whatsapp } = body;

    // Validate input
    if (!name || name.trim() === '') {
      return NextResponse.json({ success: false, error: 'Name is required' }, { status: 400 });
    }
    // Contact details shown on the manager card in partners' portals (PRT-3); empty clears them
    const contact: { telegram?: string | null; whatsapp?: string | null } = {};
    if (typeof telegram === 'string') {
      const t = telegram.trim() ? normaliseTelegram(telegram) : null;
      if (telegram.trim() && !t)
        return NextResponse.json(
          { success: false, error: 'Enter a Telegram username, e.g. @name' },
          { status: 400 },
        );
      contact.telegram = t;
    }
    if (typeof whatsapp === 'string') {
      const w = whatsapp.trim() ? normalisePhone(whatsapp) : null;
      if (whatsapp.trim() && !w)
        return NextResponse.json(
          { success: false, error: 'Enter the WhatsApp number in international form, e.g. +44 7700 900123' },
          { status: 400 },
        );
      contact.whatsapp = w;
    }

    // Update user profile
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        name: name.trim(),
        ...(profilePicture && { profilePicture }),
        ...contact,
      },
    });

    // Return updated profile
    const userProfile = updatedUser;

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully',
      user: userProfile,
    });
  } catch (error) {
    log.error('PUT /api/admin/profile error', error);
    return NextResponse.json({ success: false, error: 'Failed to update profile' }, { status: 500 });
  }
}

export const PUT = withAudit('staff.profile_updated', 'user', handlePUT);
