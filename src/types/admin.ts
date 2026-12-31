import type { UserProfile, UserRole } from './domain';

export type AccessRequestStatus = 'pending' | 'approved' | 'rejected';

export interface AdminDashboardKPIs {
  total_users: number;
  active_users: number;
  inactive_users: number;
  admin_users: number;
  ai_enabled_users?: number;
  pending_password_change: number;
  pending_access_requests: number;
  active_last_7_days: number;
  active_last_30_days: number;
}

export interface MonthlyGrowthPoint {
  month: string; // YYYY-MM
  new_users: number;
  approved_requests: number;
}

export interface AdminDashboardData {
  kpis: AdminDashboardKPIs;
  monthly_growth: MonthlyGrowthPoint[];
  recent_activity: UserProfile[];
  smtp_configured: boolean;
  ai_configured?: boolean;
}

export interface AccessRequestItem {
  id: string;
  email: string;
  full_name: string;
  base_currency: string;
  locale?: string;
  note: string;
  status: AccessRequestStatus;
  reviewed_by?: string | null;
  reviewed_by_email?: string | null;
  reviewed_at?: string | null;
  rejection_reason?: string;
  created_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TemporaryPasswordResult {
  user: UserProfile;
  request?: AccessRequestItem;
  temporary_password: string;
  email_sent: boolean;
  smtp_configured: boolean;
}

export interface CreateAdminUserInput {
  email: string;
  full_name: string;
  base_currency: string;
  locale?: string;
  role: UserRole;
  temporary_password?: string;
}

export interface UpdateAdminUserInput {
  full_name?: string;
  role?: UserRole;
  is_active?: boolean;
  ai_enabled?: boolean;
}
