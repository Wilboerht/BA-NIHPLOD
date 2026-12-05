// 系统不存在 DEALER 登录角色；经销商仅作为证书中的业务数据。
export const ADMIN_ROLES = ['SUPER_ADMIN', 'AUDITOR'] as const;
export type AdminRole = typeof ADMIN_ROLES[number];
export const ALL_ROLES = [...ADMIN_ROLES] as const;
export type UserRole = typeof ALL_ROLES[number];

// ============================================================================
// 认证相关类型（统一入口，禁止在其他文件中重复定义）
// ============================================================================

export interface UserSession {
  id: string;
  phone?: string;
  username?: string;
  full_name?: string;
  email?: string | null;
  role?: string;
  is_first_login?: boolean;
  is_banned?: boolean;
  auth_source?: string;
  external_admin_id?: string | null;
  permissions?: string[];
}

export interface AuthUser {
  id: string;
  username?: string;
  phone?: string;
  full_name?: string;
  role: string;
  is_banned?: boolean;
  is_first_login?: boolean;
  token_version?: number;
  permissions?: string[];
}

export interface TokenPayload {
  id: string;
  username?: string;
  phone?: string;
  full_name?: string;
  role: string;
  is_banned?: boolean;
  token_version?: number;
  permissions?: string[];
  jti?: string;
}

// ============================================================================
// 数据库实体类型
// ============================================================================

export interface Profile {
  id: string;
  username: string;
  full_name?: string;
  phone?: string;
  role: 'SUPER_ADMIN' | 'AUDITOR';
  is_first_login: boolean;
  is_banned: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface Dealer {
  id: string;
  company_name: string;
  phone?: string;
  contact_person?: string;
  email?: string;
  address?: string;
  created_at?: string;
}

export interface Certificate {
  id: string;
  cert_number: string;
  dealer_id: string;
  template_id?: string;
  auth_scope: string;
  start_date: string;
  end_date: string;
  status: 'PENDING' | 'ISSUED' | 'REJECTED' | 'EXPIRED' | 'REVOKED';
  final_image_url?: string;
  seal_url?: string;
  auditor_id?: string;
  manager_id?: string;
  created_at?: string;
  deleted_at?: string;
  deleted_by?: string;
}

export interface Complaint {
  id: string;
  description: string;
  channel: string;
  evidence_image_url?: string;
  evidence_image_urls?: string[];
  status: 'PENDING' | 'INVESTIGATING' | 'RESOLVED' | 'REJECTED';
  handler_id?: string;
  review_note?: string;
  contact_info?: string;
  created_at: string;
  updated_at?: string;
  deleted_at?: string;
  deleted_by?: string;
}

export interface Template {
  id: string;
  name: string;
  background_url?: string;
  stamp_url?: string;
  config?: Record<string, unknown>;
}

// ============================================================================
// API 响应类型
// ============================================================================

export interface ApiResponse<T = unknown> {
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// ============================================================================
// 证书验证结果
// ============================================================================

export interface CertificateVerifyResult {
  id: string;
  dealerName: string;
  duration: string;
  scope: string;
  status: string;
  final_image_url?: string;
}
