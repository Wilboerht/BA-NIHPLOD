"use client";

import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useWorkbenchUser } from "@/components/auth/WorkbenchAuthContext";
import { Megaphone, Search, AlertTriangle, CheckCircle2, Clock, Image as ImageIcon, ExternalLink, X, Trash2, ChevronLeft, ChevronRight, User, Loader2, ShieldCheck } from "lucide-react";
import { useToast } from "@/hooks/useToast";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useModalA11y } from "@/hooks/useModalA11y";
import { useDebounce } from "@/hooks/useDebounce";
import { fetchWithTimeout } from "@/lib/fetch";
import { canDeleteComplaints, canWriteComplaints } from "@/lib/complaint-access";

interface Complaint {
  id: string;
  channel: string;
  description: string;
  status: string;
  created_at: string;
  evidence_image_url?: string;   // 兼容旧数据
  evidence_image_urls?: string[];
  review_note?: string;
  contact_info?: string;
  handled_by_name?: string | null;
  handled_by_email?: string | null;
}

// 兼容新旧字段获取图片列表
function getComplaintImages(c: Complaint): string[] {
  const urls: string[] = [];
  if (c.evidence_image_urls && c.evidence_image_urls.length > 0) {
    urls.push(...c.evidence_image_urls);
  }
  if (c.evidence_image_url && !urls.includes(c.evidence_image_url)) {
    urls.push(c.evidence_image_url);
  }
  return urls;
}

interface AuditLog {
  id: string;
  action: string;
  comment?: string;
  created_at: string;
  actor_name?: string;
  actor_username?: string;
  actor_name_current?: string;
  actor_username_current?: string;
}

export default function ComplaintsPage() {
  const { toast, confirm } = useToast();
  const user = useWorkbenchUser();
  const canWrite = canWriteComplaints(user);
  const canDelete =
    canDeleteComplaints(user) && user.auth_source !== "sso" && user.role === "SUPER_ADMIN";
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const listRequestRef = useRef(0);
  const [selectedImageUrls, setSelectedImageUrls] = useState<string[]>([]);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState("ALL"); // ALL, PENDING, INVESTIGATING
  const [activeReviewId, setActiveReviewId] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reviewComplaint, setReviewComplaint] = useState<Complaint | null>(null);

  const debouncedSearch = useDebounce(searchQuery, 300);

  // 支持工作台首页 /workbench/complaints?id=... 深链
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) return;

    let cancelled = false;
    setActiveReviewId(id);
    fetchWithTimeout(`/api/db/complaints/${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('fetch complaint failed');
        const data = await res.json();
        if (!cancelled && data?.data) {
          setReviewComplaint(data.data);
          setReviewNote(data.data.review_note || '');
        }
      })
      .catch(() => {
        if (!cancelled) setActiveReviewId(null);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEscapeKey(() => setSelectedImageUrls([]), selectedImageUrls.length > 0);
  useEscapeKey(() => setActiveReviewId(null), !!activeReviewId);
  const imageDialogRef = useRef<HTMLDivElement>(null);
  const reviewDialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(selectedImageUrls.length > 0, imageDialogRef);
  useModalA11y(!!activeReviewId, reviewDialogRef);

  // 服务端分页
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [total, setTotal] = useState(0);

  // 审计日志
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const auditRequestRef = useRef(0);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, activeTab]);

  useEffect(() => {
    fetchComplaints();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, page, debouncedSearch]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(total / pageSize));
    if (page > maxPage) setPage(maxPage);
  }, [page, total, pageSize]);

  useEffect(() => {
    setAuditLogs([]);
    if (activeReviewId) {
      fetchAuditLogs(activeReviewId);
    } else {
      auditRequestRef.current += 1;
    }
  }, [activeReviewId]);

  const fetchComplaints = async () => {
    const requestId = ++listRequestRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (activeTab !== 'ALL') params.set('status', activeTab);
      if (debouncedSearch.trim()) params.set('q', debouncedSearch.trim());
      const response = await fetchWithTimeout(`/api/db/complaints?${params.toString()}`);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '获取投诉列表失败');
      if (requestId !== listRequestRef.current) return;
      setComplaints(result.data || []);
      setTotal(result.total || 0);
    } catch (err) {
      if (requestId !== listRequestRef.current) return;
      console.error('Error fetching complaints:', err);
      setComplaints([]);
      setTotal(0);
      setLoadError(err instanceof Error ? err.message : '获取投诉列表失败');
    } finally {
      if (requestId === listRequestRef.current) setIsLoading(false);
    }
  };

  const fetchAuditLogs = async (complaintId: string) => {
    const requestId = ++auditRequestRef.current;
    setIsLoadingLogs(true);
    try {
      const res = await fetchWithTimeout(`/api/db/complaints/${complaintId}/logs`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '获取审核历史失败');
      if (requestId === auditRequestRef.current) setAuditLogs(data.data || []);
    } catch (err) {
      if (requestId !== auditRequestRef.current) return;
      console.error('Failed to fetch audit logs:', err);
      setAuditLogs([]);
    } finally {
      if (requestId === auditRequestRef.current) setIsLoadingLogs(false);
    }
  };

  const handleStatusUpdate = async (newStatus: string) => {
    if (!activeReviewId || isUpdating) return;
    setIsUpdating(true);
    try {
      const response = await fetchWithTimeout(`/api/db/complaints/${activeReviewId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus, review_note: reviewNote })
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) {
        toast({ message: "工单状态已更新！", type: "success" });
        setActiveReviewId(null);
        setReviewComplaint(null);
        setReviewNote("");
        setAuditLogs([]);
        fetchComplaints();
      } else {
        toast({ message: result.error || "更新失败", type: "error" });
      }
    } catch (err: unknown) {
      toast({ message: "更新失败：" + (err instanceof Error ? err.message : "未知错误"), type: "error" });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleDelete = async (complaint: Complaint) => {
    const ok = await confirm({ message: `确定移除工单「${complaint.id.split('-')[0]}」吗？\n将执行软删除：工单从列表移除，但证据与审计记录保留。` });
    if (!ok) return;
    setDeletingId(complaint.id);
    try {
      const response = await fetchWithTimeout(`/api/db/complaints/${complaint.id}`, {
        method: 'DELETE'
      });
      if (response.ok) {
        toast({ message: "工单已移除（软删除，证据与审计保留）", type: "success" });
        fetchComplaints();
      } else {
        const result = await response.json().catch(() => ({}));
        toast({ message: result.error || "删除失败", type: "error" });
      }
    } catch (err: unknown) {
      toast({ message: "删除失败：" + (err instanceof Error ? err.message : "未知错误"), type: "error" });
    } finally {
      setDeletingId(null);
    }
  };

  const STATUS_LABELS: Record<string, string> = {
    PENDING: '待处理',
    INVESTIGATING: '调查中',
    RESOLVED: '已解决',
    REJECTED: '无效驳回',
  };

  const formatAuditAction = (action: string): string => {
    // STATUS_CHANGE:PENDING->INVESTIGATING
    const match = action.match(/^STATUS_CHANGE:(.+)->(.+)$/);
    if (match) {
      const from = STATUS_LABELS[match[1]] || match[1];
      const to = STATUS_LABELS[match[2]] || match[2];
      return `状态变更：${from} → ${to}`;
    }
    return action;
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'PENDING':
        return <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-amber-50 text-amber-700 text-[11px] font-semibold tracking-wide uppercase"><Clock className="w-3 h-3" /> 待处理</span>;
      case 'INVESTIGATING':
        return <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-blue-50 text-blue-700 text-[11px] font-semibold tracking-wide uppercase"><AlertTriangle className="w-3 h-3" /> 调查中</span>;
      case 'RESOLVED':
        return <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-emerald-50 text-emerald-700 text-[11px] font-semibold tracking-wide uppercase"><CheckCircle2 className="w-3 h-3" /> 已解决</span>;
      case 'REJECTED':
        return <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-100 text-slate-600 text-[11px] font-semibold tracking-wide uppercase"><X className="w-3 h-3" /> 无效驳回</span>;
      default:
        return <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-100 text-slate-600 text-[11px] font-semibold tracking-wide uppercase">{status}</span>;
    }
  };

  const activeComplaint = complaints.find(c => c.id === activeReviewId) || reviewComplaint;

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="px-8 md:px-12 py-8 md:pt-10 md:pb-12 w-full max-w-7xl mx-auto flex flex-col flex-1 min-h-0">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-1">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-3">
             <Megaphone className="w-7 h-7 text-slate-900" />
             打假投诉审核
          </h1>
          <p className="text-slate-500 text-[13px]">查看并处理来自官网访客提交的侵权与假冒举报工单信息。</p>
        </motion.div>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden flex flex-col p-0">
        <div className="px-0 py-6 border-b border-slate-100/50 flex items-center justify-between bg-transparent">
          <div className="flex items-center gap-6 text-slate-500 font-semibold text-[13px] ml-2">
             <button type="button" onClick={() => { setActiveTab("ALL"); setPage(1); }} aria-pressed={activeTab === "ALL"} className={`${activeTab === "ALL" ? "text-slate-900 border-b-2 border-slate-900 pb-1" : "hover:text-slate-900 transition-colors"} cursor-pointer bg-transparent border-x-0 border-t-0`}>全部工单</button>
             <button type="button" onClick={() => { setActiveTab("PENDING"); setPage(1); }} aria-pressed={activeTab === "PENDING"} className={`${activeTab === "PENDING" ? "text-slate-900 border-b-2 border-slate-900 pb-1" : "hover:text-slate-900 transition-colors"} cursor-pointer bg-transparent border-x-0 border-t-0`}>待处理</button>
             <button type="button" onClick={() => { setActiveTab("INVESTIGATING"); setPage(1); }} aria-pressed={activeTab === "INVESTIGATING"} className={`${activeTab === "INVESTIGATING" ? "text-slate-900 border-b-2 border-slate-900 pb-1" : "hover:text-slate-900 transition-colors"} cursor-pointer bg-transparent border-x-0 border-t-0`}>调查中</button>
             <button type="button" onClick={() => { setActiveTab("RESOLVED"); setPage(1); }} aria-pressed={activeTab === "RESOLVED"} className={`${activeTab === "RESOLVED" ? "text-slate-900 border-b-2 border-slate-900 pb-1" : "hover:text-slate-900 transition-colors"} cursor-pointer bg-transparent border-x-0 border-t-0`}>已解决</button>
             <button type="button" onClick={() => { setActiveTab("REJECTED"); setPage(1); }} aria-pressed={activeTab === "REJECTED"} className={`${activeTab === "REJECTED" ? "text-slate-900 border-b-2 border-slate-900 pb-1" : "hover:text-slate-900 transition-colors"} cursor-pointer bg-transparent border-x-0 border-t-0`}>已驳回</button>
          </div>
          <div className="relative w-full max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
            <input 
              type="text" 
              placeholder="搜索工单号或涉事店铺..." 
              aria-label="搜索工单号或涉事店铺"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-slate-50/50 border border-slate-100/50 rounded-xl pl-11 pr-5 py-2.5 text-[13px] outline-none focus:bg-white focus:border-slate-300 transition-all text-slate-900 placeholder:text-slate-400"
            />
          </div>
        </div>

        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            <span>{loadError}</span>
            <button onClick={fetchComplaints} className="shrink-0 font-semibold hover:underline">重试</button>
          </div>
        )}

        <div className="overflow-auto flex-1 min-h-0 relative text-center">
          {isLoading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-slate-300 z-30 pointer-events-none">
              <div className="flex items-center gap-2 justify-center">
                <div className="w-1.5 h-1.5 rounded-full bg-slate-200 animate-pulse" />
                <div className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-pulse delay-75" />
                <div className="w-1.5 h-1.5 rounded-full bg-slate-200 animate-pulse delay-150" />
              </div>
              <span className="text-[12px] font-medium tracking-widest uppercase">接入打假举报实时链路...</span>
            </div>
          )}
          <table className="w-full text-left text-[13px] whitespace-nowrap table-auto border-separate border-spacing-0">
            <thead className="text-slate-500 font-semibold uppercase tracking-wider text-xs bg-slate-50/80">
              <tr>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">工单号 (ID)</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">涉事店铺/渠道</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">侵权描述</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">联系方式</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">证据图片</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">提交时间</th>
                <th className="px-6 py-4 border-b border-slate-50/0 sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md text-center">状态</th>
                <th className="px-6 py-4 border-b border-slate-50/0 text-right sticky top-0 bg-slate-50/80 z-20 backdrop-blur-md">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 text-slate-700 font-medium">
              {!isLoading && complaints.map((complaint) => (
                  <tr key={complaint.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-6 py-4 font-mono text-[10px] text-slate-400" title={complaint.id}>{complaint.id.split('-')[0]}...</td>
                    <td className="px-6 py-4 font-bold text-slate-900">{complaint.channel || "-"}</td>
                    <td className="px-6 py-4 text-slate-500 max-w-[200px] truncate" title={complaint.description}>{complaint.description}</td>
                    <td className="px-6 py-4 text-slate-500 max-w-[120px] truncate" title={complaint.contact_info || ''}>{complaint.contact_info || "-"}</td>
                    <td className="px-6 py-4">
                      {(() => {
                        const imgs = getComplaintImages(complaint);
                        return imgs.length > 0 ? (
                          <button 
                            onClick={() => { setSelectedImageUrls(imgs); setSelectedImageIndex(0); }} 
                            className="p-1.5 bg-slate-100 hover:bg-slate-200 rounded text-slate-600 transition-colors relative"
                          >
                             <ImageIcon className="w-4 h-4" />
                             {imgs.length > 1 && (
                               <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-slate-800 text-white text-[8px] rounded-full flex items-center justify-center font-bold">{imgs.length}</span>
                             )}
                          </button>
                        ) : (
                          <span className="text-slate-300 text-xs">-</span>
                        );
                      })()}
                    </td>
                    <td className="px-6 py-4 text-xs tabular-nums text-slate-500">
                      {complaint.created_at ? new Date(complaint.created_at).toLocaleString() : '-'}
                    </td>
                    <td className="px-6 py-4 text-center">
                      {getStatusBadge(complaint.status)}
                    </td>
                     <td className="px-6 py-4 text-right whitespace-nowrap align-middle">
                        <div className="flex items-center justify-end gap-1 opacity-60 group-hover:opacity-100 transition-opacity">
                          <button
                            onClick={() => {
                              setActiveReviewId(complaint.id);
                              setReviewNote(complaint.review_note || '');
                            }}
                            className="text-slate-600 hover:bg-slate-100 h-8 px-4 rounded-lg font-bold text-[11px] inline-flex items-center gap-2 transition-all tracking-wide leading-none"
                          >
                             <ExternalLink className="w-3.5 h-3.5 opacity-60" />
                             进入审核
                          </button>
                          {canDelete && (
                            <button
                              onClick={() => handleDelete(complaint)}
                              disabled={deletingId === complaint.id}
                              className="text-slate-400 hover:text-rose-500 h-8 w-8 flex items-center justify-center rounded-lg hover:bg-rose-50 transition-all font-bold text-[11px] leading-none disabled:opacity-50"
                              title="移除工单（软删除）"
                            >
                              {deletingId === complaint.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                     </td>
                  </tr>
                ))
              }
            </tbody>
          </table>

          {!isLoading && !loadError && complaints.length === 0 && (
            <div className="absolute inset-0 top-12 flex flex-col items-center justify-center gap-3 text-slate-400 pointer-events-none">
              <div className="w-12 h-12 bg-slate-50 rounded-full flex items-center justify-center text-slate-200">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <span className="text-[13px] font-medium tracking-tight">暂无匹配的举报工单记录</span>
            </div>
          )}
        </div>

        {/* 分页 */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-2 py-4 border-t border-slate-100">
            <span className="text-xs text-slate-400 font-medium">
              共 {total} 条，第 {page} / {totalPages} 页
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
                type="button"
                aria-label="上一页"
                className="p-2 rounded-lg bg-slate-50 text-slate-500 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                type="button"
                aria-label="下一页"
                className="p-2 rounded-lg bg-slate-50 text-slate-500 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 图片预览模态框 */}
      <AnimatePresence>
        {selectedImageUrls.length > 0 && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[110] flex items-center justify-center p-6 bg-slate-900/80 backdrop-blur-sm"
            ref={imageDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="证据图片预览"
            onClick={() => setSelectedImageUrls([])}
          >
            <div className="relative max-w-4xl w-full bg-white p-2 rounded-2xl shadow-2xl" onClick={e => e.stopPropagation()}>
               <button onClick={() => setSelectedImageUrls([])} type="button" aria-label="关闭图片预览" className="absolute -top-12 right-0 text-white hover:text-slate-300 transition-colors">
                 <X className="w-8 h-8" />
               </button>
               <div className="relative">
                 {/* eslint-disable-next-line @next/next/no-img-element */}
                 <img src={selectedImageUrls[selectedImageIndex]} alt={`证据 ${selectedImageIndex + 1}/${selectedImageUrls.length}`} className="w-full h-auto max-h-[80vh] object-contain rounded-xl" />
                 {selectedImageUrls.length > 1 && (
                   <>
                     <button
                       onClick={() => setSelectedImageIndex(i => i > 0 ? i - 1 : selectedImageUrls.length - 1)}
                       type="button"
                       aria-label="上一张证据"
                       className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 hover:bg-white rounded-full flex items-center justify-center shadow-lg transition-colors"
                     >
                       <ChevronLeft className="w-5 h-5 text-slate-700" />
                     </button>
                     <button
                       onClick={() => setSelectedImageIndex(i => i < selectedImageUrls.length - 1 ? i + 1 : 0)}
                       type="button"
                       aria-label="下一张证据"
                       className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 hover:bg-white rounded-full flex items-center justify-center shadow-lg transition-colors"
                     >
                       <ChevronRight className="w-5 h-5 text-slate-700" />
                     </button>
                     <div className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-black/60 text-white text-xs font-bold px-3 py-1 rounded-full">
                       {selectedImageIndex + 1} / {selectedImageUrls.length}
                     </div>
                   </>
                 )}
               </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 审核面板模态框 */}
      <AnimatePresence>
        {activeReviewId && activeComplaint && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div 
               initial={{ opacity: 0 }} 
               animate={{ opacity: 1 }} 
               exit={{ opacity: 0 }}
               onClick={() => setActiveReviewId(null)}
               className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
            />
            <motion.div 
               initial={{ opacity: 0, scale: 0.98, y: 10 }}
               animate={{ opacity: 1, scale: 1, y: 0 }}
               exit={{ opacity: 0, scale: 0.98, y: 10 }}
               ref={reviewDialogRef}
               tabIndex={-1}
               role="dialog"
               aria-modal="true"
               aria-labelledby="complaint-review-title"
               className="relative max-w-xl w-full bg-white rounded-[32px] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col" 
               onClick={e => e.stopPropagation()}
            >
               <div className="flex justify-between items-start px-8 md:px-10 pt-8 md:pt-10 pb-6 shrink-0">
                  <div className="space-y-1">
                    <h3 id="complaint-review-title" className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
                      <Megaphone className="w-5 h-5 text-rose-500" />
                      工单审核处理
                    </h3>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">工单 ID: <span className="font-mono">{activeReviewId}</span></p>
                  </div>
                  <button 
                    onClick={() => setActiveReviewId(null)} 
                    type="button"
                    aria-label="关闭工单审核"
                    className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-900"
                  >
                    <X className="w-6 h-6" />
                  </button>
               </div>

               {/* 投诉详情展示 */}
               <div className="flex-1 overflow-y-auto px-8 md:px-10 pb-8 md:pb-10 custom-scrollbar space-y-4">
                 <div className="bg-slate-50 rounded-2xl p-5 space-y-3">
                   <div>
                     <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">侵权描述</span>
                     <p className="text-[13px] text-slate-700 font-medium mt-1 leading-relaxed">{activeComplaint.description}</p>
                   </div>
                   {activeComplaint.channel && (
                     <div>
                       <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">涉事渠道/商铺</span>
                       <p className="text-[13px] text-slate-700 font-medium mt-1">{activeComplaint.channel}</p>
                     </div>
                   )}
                   {activeComplaint.contact_info && (
                     <div>
                       <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">联系方式</span>
                       <div className="flex items-center gap-2 mt-1">
                         <User className="w-3.5 h-3.5 text-slate-400" />
                         <span className="text-[12px] text-slate-600 font-medium">{activeComplaint.contact_info}</span>
                       </div>
                     </div>
                   )}
                   {activeComplaint.handled_by_name && (
                     <div>
                       <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">处理人</span>
                       <div className="flex items-center gap-2 mt-1">
                         <ShieldCheck className="w-3.5 h-3.5 text-slate-400" />
                         <span className="text-[12px] text-slate-600 font-medium">
                           {activeComplaint.handled_by_name}
                           {activeComplaint.handled_by_email ? `（${activeComplaint.handled_by_email}）` : ""}
                         </span>
                       </div>
                     </div>
                   )}
                   {(() => {
                     const imgs = getComplaintImages(activeComplaint);
                     return imgs.length > 0 ? (
                       <div>
                         <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">证据图片 <span className="text-slate-300 normal-case">({imgs.length} 张)</span></span>
                         <div className="flex flex-wrap gap-2 mt-2">
                           {imgs.map((url, idx) => (
                             <button 
                               key={idx}
                               onClick={() => { setSelectedImageUrls(imgs); setSelectedImageIndex(idx); }}
                               className="w-20 h-20 bg-slate-100 rounded-xl overflow-hidden hover:ring-2 hover:ring-slate-300 transition-all flex-shrink-0"
                             >
                               {/* eslint-disable-next-line @next/next/no-img-element */}
                               <img src={url} alt={`证据 ${idx + 1}`} className="w-full h-full object-cover" />
                             </button>
                           ))}
                         </div>
                       </div>
                     ) : null;
                   })()}
                   <div className="flex items-center gap-4 pt-1">
                     <span className="text-[11px] text-slate-400">提交时间: {new Date(activeComplaint.created_at).toLocaleString()}</span>
                     <span className="text-[11px]">{getStatusBadge(activeComplaint.status)}</span>
                   </div>
                 </div>

                 {/* 历史审核记录 */}
                 {isLoadingLogs && (
                   <div className="flex items-center gap-2 text-[12px] text-slate-400">
                     <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在加载审核历史...
                   </div>
                 )}
                 {auditLogs.length > 0 && (
                   <div className="space-y-2">
                     <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest ml-1">审核历史</span>
                     <div className="space-y-2 max-h-32 overflow-y-auto pr-1 custom-scrollbar">
                       {auditLogs.map((log) => (
                         <div key={log.id} className="bg-slate-50/50 rounded-xl px-4 py-2.5 text-[12px]">
                           <div className="flex items-center justify-between mb-0.5">
                             <span className="font-bold text-slate-700">{formatAuditAction(log.action)}</span>
                             <span className="text-slate-400 text-[10px]">{new Date(log.created_at).toLocaleString()}</span>
                           </div>
                           {log.comment && <p className="text-slate-500">{log.comment}</p>}
                           {(() => {
                             const actorLabel = log.actor_name || log.actor_name_current || log.actor_username_current;
                             return actorLabel ? (
                               <p className="text-slate-400 text-[10px] mt-0.5">操作人: {actorLabel}</p>
                             ) : null;
                           })()}
                         </div>
                       ))}
                     </div>
                   </div>
                 )}

                 {/* 已有审核备注（只读展示） */}
                 {activeComplaint.review_note && (
                   <div className="space-y-2">
                     <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest ml-1">当前备注</span>
                     <div className="bg-amber-50/60 border border-amber-100 rounded-2xl p-4 text-[13px] text-slate-700 font-medium leading-relaxed">
                       {activeComplaint.review_note}
                     </div>
                   </div>
                 )}

                 <div className="space-y-3">
                   <label className="text-[11px] font-bold text-slate-400 uppercase tracking-widest ml-1">{activeComplaint.review_note ? '更新审核备注' : '内部审核备注'}</label>
                   <textarea 
                     className="w-full bg-slate-50 border border-slate-100 rounded-2xl p-4 text-[13px] outline-none focus:bg-white focus:border-slate-300 transition-all font-medium h-28 resize-none placeholder:text-slate-300" 
                     placeholder="请填写详细的调查结果及处理记录，以便后续复盘..."
                     value={reviewNote}
                     disabled={!canWrite || isUpdating}
                     onChange={e => setReviewNote(e.target.value)}
                   />
                 </div>
                 
                 <div className="flex flex-col gap-3 pt-2">
                    {canWrite && activeComplaint.status !== 'RESOLVED' && activeComplaint.status !== 'REJECTED' && (
                      <>
                        <button 
                          onClick={() => handleStatusUpdate('INVESTIGATING')} 
                          disabled={isUpdating || activeComplaint.status === 'INVESTIGATING'}
                          className="w-full py-3 bg-blue-50 text-blue-700 hover:bg-blue-100 active:scale-[0.98] font-bold text-[13px] rounded-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                           <AlertTriangle className="w-4 h-4" /> 标记为“调查中”
                        </button>
                        <button 
                          onClick={() => handleStatusUpdate('RESOLVED')} 
                          disabled={isUpdating}
                          className="w-full py-3 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 active:scale-[0.98] font-bold text-[13px] rounded-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                           <CheckCircle2 className="w-4 h-4" /> 确认违规，标记已解决
                        </button>
                        <button 
                          onClick={() => handleStatusUpdate('REJECTED')} 
                          disabled={isUpdating}
                          className="w-full py-3 bg-slate-100 text-slate-600 hover:bg-slate-200 active:scale-[0.98] font-bold text-[13px] rounded-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                           <X className="w-4 h-4" /> 证据不足，拒绝工单
                        </button>
                      </>
                    )}
                    {(activeComplaint.status === 'RESOLVED' || activeComplaint.status === 'REJECTED') && (
                      <div className="py-3 bg-slate-50 text-slate-400 text-center text-[13px] font-bold rounded-xl">
                        该工单已处于终态，无法继续操作
                      </div>
                    )}
                 </div>
               </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
