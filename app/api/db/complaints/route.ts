import { NextResponse } from 'next/server';
import { getAllComplaints } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { canReadComplaints, canReadSensitiveComplaints } from '@/lib/complaint-access';

export async function GET(req: Request) {
  try {
    const { user, response } = await requireAdmin(req);
    if (response) {
      return response;
    }
    if (!user || !canReadComplaints(user)) {
      return NextResponse.json({ error: '无权限查看举报' }, { status: 403 });
    }
    const { searchParams } = new URL(req.url);
    const page = Math.min(Math.max(parseInt(searchParams.get('page') || '1', 10) || 1, 1), 10000);
    const pageSize = Math.min(Math.max(parseInt(searchParams.get('pageSize') || '50', 10) || 1, 1), 200);
    const rawStatus = searchParams.get('status');
    const ALLOWED_STATUS = ['PENDING', 'INVESTIGATING', 'RESOLVED', 'REJECTED', 'ALL'];
    if (rawStatus && !ALLOWED_STATUS.includes(rawStatus)) {
      return NextResponse.json({ error: '无效的状态筛选条件' }, { status: 400 });
    }
    const status = rawStatus || undefined;
    const q = searchParams.get('q')?.trim().slice(0, 200) || undefined;
    const sensitive = canReadSensitiveComplaints(user);
    const { data, total, error } = await getAllComplaints(page, pageSize, status, q, sensitive);

    if (error) {
      return NextResponse.json({ error: '获取投诉列表失败' }, { status: 500 });
    }

    const sanitized = (data || []).map((row) => {
      if (sensitive) return row;
      return {
        ...row,
        description: null,
        review_note: null,
        contact_info: null,
        evidence_image_url: null,
        evidence_image_urls: [],
        handled_by_email: null,
      };
    });
    return NextResponse.json({ data: sanitized, total: total || 0 });
  } catch (err: unknown) {
    console.error('[API /complaints] 异常:', err);
    return NextResponse.json(
      { error: '获取投诉列表失败' },
      { status: 500 }
    );
  }
}
