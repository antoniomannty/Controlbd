export type SidebarSectionId =
  | 'overview'
  | 'dashboard'
  | 'database'
  | 'reports'
  | 'siloCalculator'
  | 'claimsCalls'
  | 'users'
  | 'registrations'
  | 'permissions'
  | 'audit'
  | 'php';

export type SidebarCustomTitles = Partial<Record<SidebarSectionId, string>>;

export interface AuthUser {
  id: number;
  fullName: string;
  username?: string | null;
  email: string | null;
  roleId: number;
  roleName: string;
  roleSlug: string;
  status: 'active' | 'pending' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string;
  permissions: string[];
  allowedSections?: SidebarSectionId[];
  hasCustomSidebarAccess?: boolean;
}

export interface ImpersonatorInfo {
  id: number;
  fullName: string;
  username?: string | null;
  email: string | null;
}

export interface AuthStatus {
  needsBootstrap: boolean;
  hasEnvPasscode: boolean;
  registrationMode: 'open' | 'approval' | 'closed';
}

export interface RoleItem {
  id: number;
  name: string;
  slug: string;
  description: string;
  is_system: number;
  user_count?: number;
  created_at?: string;
  sidebarSections?: SidebarSectionId[] | null;
  effectiveSidebarSections?: SidebarSectionId[];
}

export interface PermissionItem {
  id: number;
  code: string;
  name: string;
  category: string;
  description: string;
}

export interface RolePermissionMapping {
  role_id: number;
  permission_id: number;
}

export interface UserDirectoryItem {
  id: number;
  full_name: string;
  username?: string | null;
  email: string | null;
  role_id: number;
  role_name: string;
  role_slug: string;
  status: 'active' | 'pending' | 'suspended';
  last_login_at: string | null;
  created_at: string;
  sidebar_sections?: SidebarSectionId[] | null;
  effective_sidebar_sections?: SidebarSectionId[];
  role_sidebar_sections?: SidebarSectionId[];
  role_permissions?: string[];
}

export interface RegistrationRequestItem {
  id: number;
  full_name: string;
  username?: string | null;
  email: string | null;
  role_id: number;
  role_name: string;
  role_slug: string;
  status: 'pending';
  created_at: string;
}

export interface TableColumn {
  name: string;
  type: string;
  notnull: boolean;
  pk: boolean;
  unique?: boolean;
}

export interface TableMeta {
  name: string;
  rowCount: number;
  columns: TableColumn[];
}

export interface AuditLogItem {
  id: number;
  user_id: number | null;
  user_email: string;
  action: string;
  target: string;
  details: string;
  created_at: string;
}

export interface OverviewData {
  tablesCount: number;
  totalRows: number;
  users: {
    total: number;
    active: number;
    pending: number;
    suspended: number;
  };
  rolesCount: number;
  permissionsCount: number;
  tables: { name: string; rowCount: number; columnCount: number }[];
  recentLogs: AuditLogItem[];
  backupStatus?: {
    interval: BackupInterval;
    lastBackupAt: string | null;
    isOverdue: boolean;
  };
}

export type PhpDriver = 'mysql' | 'sqlite' | 'pgsql';

export type SqlBackupDialect = 'sqlite' | 'mysql' | 'pgsql';
export type SqlBackupScope = 'full' | 'business';
export type BackupInterval = 'manual' | 'daily' | 'weekly' | 'monthly';

export interface SqlBackupStatus {
  interval: BackupInterval;
  lastBackupAt: string | null;
  lastBackupBy: string | null;
  lastBackupMeta: string | null;
  lastAutoBackupFile?: string | null;
  nextDueAt: string | null;
  isOverdue: boolean;
  canExportFull: boolean;
  applicationTables: { name: string; rowCount: number }[];
  systemTables: string[];
  history: AuditLogItem[];
}

export interface SqlBackupPreview {
  filename: string;
  dialect: SqlBackupDialect;
  scope: SqlBackupScope;
  tablesExported: string[];
  totalRows: number;
  byteSize: number;
  sha256: string;
  generatedAt: string;
  sqlPreview: string;
  truncated: boolean;
}

export interface PhpProjectFile {
  path: string;
  language: 'php' | 'sql' | 'json' | 'markdown' | 'env' | 'css' | 'yaml' | 'docker';
  description: string;
  content: string;
}

export type DashboardWidgetType =
  | 'kpi'
  | 'gauge'
  | 'summary'
  | 'bar'
  | 'hbar'
  | 'pie'
  | 'line'
  | 'radar'
  | 'scatter'
  | 'pivot'
  | 'table';

export interface DashboardWidgetConfig {
  aggregation?: 'count' | 'sum' | 'avg' | 'min' | 'max';
  column?: string;
  prefix?: string;
  suffix?: string;
  target?: number;
  groupBy?: string;
  rowGroup?: string;
  colGroup?: string;
  metric?: 'count' | 'sum' | 'avg';
  valueColumn?: string;
  dateGranularity?: 'raw' | 'day' | 'month';
  chartVariant?: 'donut' | 'pie' | 'area' | 'line';
  xColumn?: string;
  yColumn?: string;
  labelColumn?: string;
  columns?: string[];
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC';
  limit?: number;
}

export type DashboardWidgetSpan = 1 | 2 | 3 | 4 | 5 | 6;

export interface EvaluatedDashboardWidget {
  id: number;
  title: string;
  widgetType: DashboardWidgetType;
  tableName: string;
  config: DashboardWidgetConfig;
  span: DashboardWidgetSpan;
  position: number;
  status: 'ok' | 'missing_table' | 'missing_column';
  errorMessage?: string;
  data?: {
    value?: number;
    rowCount?: number;
    unfilteredValue?: number;
    unfilteredRowCount?: number;
    target?: number;
    progressPct?: number;
    summary?: {
      count: number;
      sum: number;
      avg: number;
      min: number;
      max: number;
    };
    total?: number;
    bars?: { label: string; value: number }[];
    series?: { label: string; value: number }[];
    points?: { x: number; y: number; label: string }[];
    pivotRows?: string[];
    pivotCols?: string[];
    cells?: Record<string, Record<string, number>>;
    rowTotals?: Record<string, number>;
    colTotals?: Record<string, number>;
    grandTotal?: number;
    columns?: string[];
    rows?: Record<string, unknown>[];
    totalRowCount?: number;
  };
}

export interface ShareLinkItem {
  id: number;
  token_preview: string;
  label: string;
  link_type: 'invite' | 'access';
  role_id: number | null;
  role_name: string | null;
  role_slug: string | null;
  auto_activate: boolean;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: number;
  creator_name: string | null;
  created_at: string;
  status: 'active' | 'revoked' | 'expired' | 'exhausted';
}

export interface InviteValidationInfo {
  valid: boolean;
  label: string;
  roleName: string;
  autoActivate: boolean;
  expiresAt: string | null;
  remainingUses: number | null;
}

export interface AppUpdateState {
  revision: number;
  appVersion: string;
  updatedAt: string | null;
  updatedBy: string | null;
  releaseNotes: string;
  connectedClients?: number;
}

export interface PhpMyAdminConfig {
  connectionMode?: 'mysql' | 'apache';
  host: string;
  port: number;
  database: string;
  username: string;
  hasPassword: boolean;
  phpMyAdminUrl: string;
  apacheUrl?: string;
  apachePort?: number;
  hasApacheToken?: boolean;
  exportScope: SqlBackupScope;
  autoExportEnabled: boolean;
  backgroundSyncEnabled: boolean;
  lastBgCheckAt?: string | null;
  bgRunsCount?: number;
  lastSyncAt: string | null;
  lastSyncStatus: 'idle' | 'pushed' | 'snapshot' | 'error';
  lastSyncMessage: string;
  lastSyncTablesCount: number;
  lastSyncRowsCount: number;
  lastSyncFilename: string;
}

export interface PhpMyAdminSyncResult {
  ok: boolean;
  pushedToMysql: boolean;
  viaApache?: boolean;
  apacheServer?: string;
  status: 'pushed' | 'snapshot' | 'error';
  message: string;
  sql: string;
  filename: string;
  databaseName: string;
  scope: SqlBackupScope;
  tablesExported: string[];
  tablesCount: number;
  totalRows: number;
  byteSize: number;
  lastSyncAt: string;
  phpMyAdminUrl: string;
  phpMyAdminImportUrl: string;
  mysqlVersion?: string;
}

export interface PasswordResetRequestItem {
  id: number;
  user_id: number;
  full_name: string;
  username: string | null;
  email: string | null;
  role_name: string;
  role_slug: string;
  identifier_submitted: string;
  note: string;
  created_at: string;
}

export interface ResetTokenValidationInfo {
  valid: boolean;
  userDisplayName: string;
  userIdentifier: string;
  expiresAt: string;
}

export type ClaimFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'email'
  | 'phone'
  | 'date'
  | 'select'
  | 'radio'
  | 'multiselect'
  | 'checkbox';

export interface ClaimFormField {
  id: string;
  key: string;
  label: string;
  type: ClaimFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface ClaimLinkedColumnMapping {
  sourceFieldKey: string;
  columnName: string;
  type: 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';
}

export interface ClaimFormItem {
  id: number;
  public_token: string;
  title: string;
  description: string;
  fields: ClaimFormField[];
  status: 'active' | 'closed';
  linked_table_name: string | null;
  linked_table_exists: boolean;
  linked_column_map: ClaimLinkedColumnMapping[];
  responses_count: number;
  unsynced_count: number;
  created_by: number | null;
  creator_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClaimFormResponseItem {
  id: number;
  form_id: number;
  folio: string;
  channel: 'web' | 'email' | 'whatsapp' | 'llamada';
  respondent_label: string;
  answers: Record<string, string | number | boolean | string[] | null>;
  synced_to_table_at: string | null;
  created_at: string;
}

export interface PublicClaimFormInfo {
  title: string;
  description: string;
  status: 'active' | 'closed';
  fields: ClaimFormField[];
}
