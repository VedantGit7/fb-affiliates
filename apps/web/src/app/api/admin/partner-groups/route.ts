import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('partner-groups');

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;

  try {
    // Get all partner groups with member count
    const partnerGroups = await prisma.partnerGroup.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Get affiliate counts for each partner group
    const affiliateCounts = await Promise.all(
      partnerGroups.map(async (pg) => {
        const count = await prisma.affiliate.count({
          where: { partnerGroupId: pg.id } as any,
        });
        return { id: pg.id, count };
      }),
    );

    const countMap = new Map(affiliateCounts.map((ac) => [ac.id, ac.count]));

    return NextResponse.json({
      success: true,
      partnerGroups: partnerGroups.map((pg) => ({
        id: pg.id,
        name: pg.name,
        description: pg.description,
        signupUrl: pg.signupUrl,
        isDefault: pg.isDefault,
        memberCount: countMap.get(pg.id) || 0,
        createdAt: pg.createdAt,
        updatedAt: pg.updatedAt,
      })),
    });
  } catch (error) {
    log.error('Partner groups API error', error);
    return NextResponse.json({ error: 'Failed to fetch partner groups' }, { status: 500 });
  }
}

async function handlePOST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;

  try {
    const body = await request.json();
    const { name, description, signupUrl, isDefault } = body;

    // Validation
    if (!name || typeof name !== 'string') {
      return NextResponse.json({ error: 'Partner group name is required' }, { status: 400 });
    }

    // If this is set as default, unset other defaults
    if (isDefault) {
      await prisma.partnerGroup.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
    }

    // Create partner group
    const partnerGroup = await prisma.partnerGroup.create({
      data: {
        name,
        description: description || null,
        signupUrl: signupUrl || null,
        isDefault: isDefault || false,
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Partner group created successfully',
      partnerGroup,
    });
  } catch (error) {
    log.error('Create partner group error', error);
    return NextResponse.json({ error: 'Failed to create partner group' }, { status: 500 });
  }
}

async function handlePUT(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;

  try {
    const body = await request.json();
    const { id, name, description, signupUrl, isDefault } = body;

    if (!id) {
      return NextResponse.json({ error: 'Partner group ID is required' }, { status: 400 });
    }

    // If this is set as default, unset other defaults
    if (isDefault) {
      await prisma.partnerGroup.updateMany({
        where: {
          isDefault: true,
          NOT: { id },
        },
        data: { isDefault: false },
      });
    }

    // Update partner group
    const partnerGroup = await prisma.partnerGroup.update({
      where: { id },
      data: {
        ...(name && { name }),
        ...(description !== undefined && { description }),
        ...(signupUrl !== undefined && { signupUrl }),
        ...(isDefault !== undefined && { isDefault }),
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Partner group updated successfully',
      partnerGroup,
    });
  } catch (error) {
    log.error('Update partner group error', error);
    return NextResponse.json({ error: 'Failed to update partner group' }, { status: 500 });
  }
}

async function handleDELETE(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Partner group ID is required' }, { status: 400 });
    }

    // Check if group has members
    const group = await prisma.partnerGroup.findUnique({
      where: { id },
    });

    if (!group) {
      return NextResponse.json({ error: 'Partner group not found' }, { status: 404 });
    }

    // Count affiliates in this group
    const memberCount = await prisma.affiliate.count({
      where: { partnerGroupId: id } as any,
    });

    if (memberCount > 0) {
      return NextResponse.json(
        { error: `Cannot delete partner group with ${memberCount} active member(s)` },
        { status: 400 },
      );
    }

    // Delete partner group
    await prisma.partnerGroup.delete({
      where: { id },
    });

    return NextResponse.json({
      success: true,
      message: 'Partner group deleted successfully',
    });
  } catch (error) {
    log.error('Delete partner group error', error);
    return NextResponse.json({ error: 'Failed to delete partner group' }, { status: 500 });
  }
}

export const POST = withAudit('partner_group.create', 'partner_group', handlePOST);
export const PUT = withAudit('partner_group.update', 'partner_group', handlePUT);
export const DELETE = withAudit('partner_group.delete', 'partner_group', handleDELETE);
