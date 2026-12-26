import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('settings');

/** The signed-in staff member. The proxy has already checked the role and that the account is active. */
async function verifyAdmin(req: NextRequest) {
  const userId = req.headers.get('x-user-id');
  return userId ? prisma.user.findUnique({ where: { id: userId } }) : null;
}

// GET /api/admin/settings/profile - Get current user profile
export async function GET(req: NextRequest) {
  const denied = requirePermission(req, 'account.self');
  if (denied) return denied;

  try {
    const user = await verifyAdmin(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const userData = await prisma.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        profilePicture: true,
        role: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!userData) {
      return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      profile: userData,
    });
  } catch (error) {
    log.error('GET /api/admin/settings/profile error', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch profile' }, { status: 500 });
  }
}

// PUT /api/admin/settings/profile - Update user profile
async function handlePUT(req: NextRequest) {
  const denied = requirePermission(req, 'account.self');
  if (denied) return denied;

  try {
    const user = await verifyAdmin(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { name, email, profilePicture } = body;

    // Validate required fields
    if (!name || !email) {
      return NextResponse.json({ success: false, error: 'Name and email are required' }, { status: 400 });
    }

    // Check if email is already taken by another user
    if (email !== user.email) {
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser && existingUser.id !== user.id) {
        return NextResponse.json({ success: false, error: 'Email is already in use' }, { status: 400 });
      }
    }

    // Update user profile
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        name,
        email,
        profilePicture: profilePicture || null,
        updatedAt: new Date(),
      },
      select: {
        id: true,
        name: true,
        email: true,
        profilePicture: true,
        role: true,
        updatedAt: true,
      },
    });

    return NextResponse.json({
      success: true,
      profile: updatedUser,
      message: 'Profile updated successfully',
    });
  } catch (error) {
    log.error('PUT /api/admin/settings/profile error', error);
    return NextResponse.json({ success: false, error: 'Failed to update profile' }, { status: 500 });
  }
}

export const PUT = withAudit('staff.profile_updated', 'user', handlePUT);
