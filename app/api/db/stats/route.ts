import { NextResponse } from 'next/server';
import { getDashboardStats } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { canReadComplaints } from '@/lib/complaint-access';
import { CERTIFICATE_PERMISSIONS, hasCertificatePermission } from '@/lib/certificate/access';

export async function GET(req: Request) {
  try {
    // 权限检查：只有管理员可以查看统计数据
    const { user, response } = await requireAdmin(req);
    if (response) {
      return response;
    }

    const canIssue = hasCertificatePermission(user!, CERTIFICATE_PERMISSIONS.issue);
    const { data, error } = await getDashboardStats(
      user?.role === 'AUDITOR' && !canIssue ? user.id : undefined,
      {
        includeCertificates: hasCertificatePermission(user!, CERTIFICATE_PERMISSIONS.read),
        includeComplaints: canReadComplaints(user!),
      },
    );

    if (error) {
      return NextResponse.json(
        { error: '获取统计数据失败' },
        { status: 500 }
      );
    }

    return NextResponse.json({ data });
  } catch (err: unknown) {
    console.error('[API] Get dashboard stats error:', err);
    return NextResponse.json(
      { error: '获取统计数据失败' },
      { status: 500 }
    );
  }
}
