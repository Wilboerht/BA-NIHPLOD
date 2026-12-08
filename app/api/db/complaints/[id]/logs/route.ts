import { NextResponse } from 'next/server';
import { getComplaintAuditLogs } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { canReadComplaints, canReadSensitiveComplaints } from '@/lib/complaint-access';
import { isUuid } from '@/lib/validation';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    if (!isUuid(id)) {
      return NextResponse.json({ error: '工单 ID 格式无效' }, { status: 400 });
    }

    // 权限检查
    const { user, response } = await requireAdmin(req);
    if (response) {
      return response;
    }
    if (!user || !canReadComplaints(user)) {
      return NextResponse.json({ error: '无权限查看举报日志' }, { status: 403 });
    }

    const { data, error } = await getComplaintAuditLogs(
      id,
      canReadSensitiveComplaints(user)
    );

    if (error) {
      return NextResponse.json({ error: '获取审计日志失败' }, { status: 500 });
    }

    return NextResponse.json({ data: data || [] });
  } catch (err: unknown) {
    console.error('[API] Get complaint logs error:', err);
    return NextResponse.json(
      { error: '获取审计日志失败' },
      { status: 500 }
    );
  }
}
