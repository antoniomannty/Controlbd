import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(process.cwd(), 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'basecore.db'));

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export const INTERNAL_TABLES = new Set([
  'roles',
  'permissions',
  'role_permissions',
  'users',
  'sessions',
  'audit_logs',
  'system_settings',
  'dashboard_widgets',
  'share_links',
  'password_reset_tokens',
  'password_reset_requests',
  'table_calculated_columns',
  'saved_reports',
  'claim_forms',
  'claim_form_responses',
  'sqlite_sequence',
]);

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INTEGER NOT NULL,
      permission_id INTEGER NOT NULL,
      PRIMARY KEY (role_id, permission_id),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      username TEXT UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      role_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (role_id) REFERENCES roles(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      impersonated_user_id INTEGER DEFAULT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (impersonated_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_email TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dashboard_widgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      widget_type TEXT NOT NULL CHECK (widget_type IN ('kpi', 'gauge', 'summary', 'bar', 'hbar', 'pie', 'line', 'radar', 'scatter', 'table')),
      table_name TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      span INTEGER NOT NULL DEFAULT 1 CHECK (span BETWEEN 1 AND 6),
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS share_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      token_preview TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      link_type TEXT NOT NULL CHECK (link_type IN ('invite', 'access')),
      role_id INTEGER,
      auto_activate INTEGER NOT NULL DEFAULT 1,
      max_uses INTEGER,
      uses_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      revoked_at TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  migrateUsersOptionalEmail();
  migrateRolesSidebarSections();
  migrateUsersSidebarSections();
  migrateSessionsImpersonation();
  migrateDashboardWidgetsTypes();
  ensurePasswordResetTables();
  ensureCalculatedColumnsTable();
  ensureSavedReportsTable();
  ensureClaimsTablesAndPermissions();
  migrateRemoveDefaultClientesTable();
  migrateRemoveDefaultSampleTables();
  seedRolesAndPermissions();
  seedSampleBusinessTables();
}

function ensureCalculatedColumnsTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS table_calculated_columns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      column_name TEXT NOT NULL,
      formula TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'number',
      decimals INTEGER NOT NULL DEFAULT 2,
      base_row INTEGER NOT NULL DEFAULT 1,
      cell_mode TEXT NOT NULL DEFAULT 'relative',
      position INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(table_name, column_name)
    );
  `);

  const cols = db.prepare('PRAGMA table_info(table_calculated_columns)').all() as { name: string }[];
  if (cols.length > 0 && !cols.some((c) => c.name === 'base_row')) {
    db.exec('ALTER TABLE table_calculated_columns ADD COLUMN base_row INTEGER NOT NULL DEFAULT 1;');
  }
  if (cols.length > 0 && !cols.some((c) => c.name === 'cell_mode')) {
    db.exec(
      "ALTER TABLE table_calculated_columns ADD COLUMN cell_mode TEXT NOT NULL DEFAULT 'relative';"
    );
  }
}

function ensureSavedReportsTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS saved_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      config_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
}

function ensureClaimsTablesAndPermissions(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS claim_forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      public_token TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      fields_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
      linked_table_name TEXT,
      linked_column_map_json TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS claim_form_responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      form_id INTEGER NOT NULL,
      folio TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'email', 'whatsapp', 'llamada')),
      respondent_label TEXT NOT NULL DEFAULT '',
      answers_json TEXT NOT NULL DEFAULT '{}',
      synced_to_table_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (form_id) REFERENCES claim_forms(id) ON DELETE CASCADE
    );
  `);

  db.prepare(
    `INSERT OR IGNORE INTO permissions (code, name, category, description)
     VALUES (?, ?, ?, ?)`
  ).run(
    'claims.manage',
    'Gestionar llamada reclamaciones',
    'Llamada reclamaciones',
    'Crear formularios de reclamaciones, enviarlos por correo o WhatsApp, consultar respuestas y generar tablas.'
  );

  if (getSetting('claims_perm_seeded_v1', '') !== '1') {
    const perm = db
      .prepare("SELECT id FROM permissions WHERE code = 'claims.manage' LIMIT 1")
      .get() as { id: number } | undefined;
    if (perm) {
      const targetRoles = db
        .prepare("SELECT id FROM roles WHERE slug IN ('administrador', 'editor')")
        .all() as { id: number }[];
      const assign = db.prepare(
        'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)'
      );
      for (const r of targetRoles) {
        assign.run(r.id, perm.id);
      }
      setSetting('claims_perm_seeded_v1', '1');
    }
  }
}

function migrateRemoveDefaultClientesTable(): void {
  if (getSetting('removed_default_clientes_table', '') === '1') return;
  db.exec('DROP TABLE IF EXISTS clientes;');
  db.prepare("DELETE FROM dashboard_widgets WHERE table_name = 'clientes'").run();
  db.prepare("DELETE FROM table_calculated_columns WHERE table_name = 'clientes'").run();
  setSetting('removed_default_clientes_table', '1');
}

function migrateRemoveDefaultSampleTables(): void {
  if (getSetting('removed_default_productos_proyectos_tables', '') === '1') return;
  db.exec('DROP TABLE IF EXISTS productos;');
  db.exec('DROP TABLE IF EXISTS proyectos;');
  db.prepare("DELETE FROM dashboard_widgets WHERE table_name IN ('productos', 'proyectos')").run();
  db.prepare(
    "DELETE FROM table_calculated_columns WHERE table_name IN ('productos', 'proyectos')"
  ).run();
  setSetting('removed_default_productos_proyectos_tables', '1');
}

export interface AppUpdateState {
  revision: number;
  appVersion: string;
  updatedAt: string | null;
  updatedBy: string | null;
  releaseNotes: string;
}

export interface AppUpdateSummary extends AppUpdateState {
  updatedAt: string;
  updatedBy: string;
  integrityStatus: string;
  tablesPreserved: number;
  totalRowsPreserved: number;
  tableNames: string[];
}

function getPackageAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(pkgRaw) as { version?: string };
    if (parsed.version && parsed.version !== '0.0.0') {
      return parsed.version;
    }
  } catch {
    // fallback below
  }
  return '1.0.0';
}

export function getAppUpdateState(): AppUpdateState {
  const revisionRaw = Number.parseInt(getSetting('app_update_revision', '1'), 10);
  const revision = Number.isFinite(revisionRaw) && revisionRaw >= 1 ? revisionRaw : 1;
  const updatedAt = getSetting('last_app_update_at', '') || null;
  const updatedBy = getSetting('last_app_update_by', '') || null;
  const releaseNotes = getSetting('app_update_notes', '');

  return {
    revision,
    appVersion: getPackageAppVersion(),
    updatedAt,
    updatedBy,
    releaseNotes,
  };
}

export function runNonDestructiveAppUpdate(
  updatedBy: string,
  releaseNotesInput?: string
): AppUpdateSummary {
  // Ejecuta únicamente migraciones aditivas idempotentes; no modifica ni reinicia tablas existentes
  migrateUsersOptionalEmail();
  migrateRolesSidebarSections();
  migrateUsersSidebarSections();
  migrateSessionsImpersonation();
  migrateDashboardWidgetsTypes();
  ensurePasswordResetTables();
  ensureCalculatedColumnsTable();
  ensureSavedReportsTable();
  ensureClaimsTablesAndPermissions();

  const integrityRow = db.prepare('PRAGMA integrity_check;').get() as
    | { integrity_check?: string }
    | undefined;
  const integrityStatus = String(integrityRow?.integrity_check ?? 'ok');
  if (integrityStatus.toLowerCase() !== 'ok') {
    throw new Error(`Verificación de integridad de base de datos fallida: ${integrityStatus}`);
  }

  db.exec('PRAGMA wal_checkpoint(PASSIVE);');

  const tables = getApplicationTables();
  const totalRowsPreserved = tables.reduce((acc, t) => acc + t.rowCount, 0);
  const updatedAt = new Date().toISOString();
  const appVersion = getPackageAppVersion();
  const currentRevision = Number.parseInt(getSetting('app_update_revision', '1'), 10);
  const nextRevision = (Number.isFinite(currentRevision) && currentRevision >= 1 ? currentRevision : 1) + 1;
  const releaseNotes = String(releaseNotesInput ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);

  setSetting('app_update_revision', String(nextRevision));
  setSetting('last_app_update_at', updatedAt);
  setSetting('last_app_update_by', updatedBy);
  setSetting('app_update_notes', releaseNotes);

  return {
    revision: nextRevision,
    updatedAt,
    updatedBy,
    releaseNotes,
    appVersion,
    integrityStatus,
    tablesPreserved: tables.length,
    totalRowsPreserved,
    tableNames: tables.map((t) => t.name),
  };
}

function migrateDashboardWidgetsTypes(): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_widgets' LIMIT 1")
    .get() as { sql: string } | undefined;
  if (!row || !row.sql) return;
  if (
    row.sql.includes("'pie'") &&
    row.sql.includes("'line'") &&
    row.sql.includes("'gauge'") &&
    row.sql.includes("'summary'") &&
    row.sql.includes("'hbar'") &&
    row.sql.includes("'radar'") &&
    row.sql.includes("'scatter'") &&
    row.sql.includes("'pivot'") &&
    row.sql.includes('BETWEEN 1 AND 6')
  ) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE dashboard_widgets_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        widget_type TEXT NOT NULL CHECK (widget_type IN ('kpi', 'gauge', 'summary', 'bar', 'hbar', 'pie', 'line', 'radar', 'scatter', 'pivot', 'table')),
        table_name TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        span INTEGER NOT NULL DEFAULT 1 CHECK (span BETWEEN 1 AND 6),
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO dashboard_widgets_migrated (id, user_id, title, widget_type, table_name, config_json, span, position, created_at)
      SELECT id, user_id, title, widget_type, table_name, config_json, span, position, created_at
      FROM dashboard_widgets;
      DROP TABLE dashboard_widgets;
      ALTER TABLE dashboard_widgets_migrated RENAME TO dashboard_widgets;
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function migrateSessionsImpersonation(): void {
  const cols = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (cols.length > 0 && !cols.some((c) => c.name === 'impersonated_user_id')) {
    db.exec(
      'ALTER TABLE sessions ADD COLUMN impersonated_user_id INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL;'
    );
  }
}

function migrateRolesSidebarSections(): void {
  const cols = db.prepare('PRAGMA table_info(roles)').all() as { name: string }[];
  if (cols.length > 0 && !cols.some((c) => c.name === 'sidebar_sections_json')) {
    db.exec('ALTER TABLE roles ADD COLUMN sidebar_sections_json TEXT DEFAULT NULL;');
  }
}

function migrateUsersSidebarSections(): void {
  const cols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (cols.length > 0 && !cols.some((c) => c.name === 'sidebar_sections_json')) {
    db.exec('ALTER TABLE users ADD COLUMN sidebar_sections_json TEXT DEFAULT NULL;');
  }
}

function ensurePasswordResetTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_preview TEXT NOT NULL,
      created_by INTEGER,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      identifier_submitted TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
      resolved_by INTEGER,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);
}

function migrateUsersOptionalEmail(): void {
  const cols = db.prepare('PRAGMA table_info(users)').all() as {
    name: string;
    notnull: number;
  }[];
  if (cols.length === 0) return;

  const hasUsername = cols.some((c) => c.name === 'username');
  const emailCol = cols.find((c) => c.name === 'email');
  const emailStillRequired = emailCol ? emailCol.notnull === 1 : false;

  if (hasUsername && !emailStillRequired) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE users_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        username TEXT UNIQUE,
        email TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        role_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (role_id) REFERENCES roles(id)
      );
    `);
    const usernameExpr = hasUsername ? 'username' : 'NULL';
    db.exec(`
      INSERT INTO users_migrated (id, full_name, username, email, password_hash, role_id, status, last_login_at, created_at)
      SELECT id, full_name, ${usernameExpr}, email, password_hash, role_id, status, last_login_at, created_at
      FROM users;
    `);
    db.exec('DROP TABLE users;');
    db.exec('ALTER TABLE users_migrated RENAME TO users;');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function seedRolesAndPermissions(): void {
  const roleCount = db.prepare('SELECT COUNT(*) AS count FROM roles').get() as { count: number };
  if (roleCount.count === 0) {
    const insertRole = db.prepare(
      'INSERT INTO roles (name, slug, description, is_system) VALUES (?, ?, ?, ?)'
    );
    insertRole.run('Administrador', 'administrador', 'Control total del esquema, usuarios, matriz de permisos y auditoría.', 1);
    insertRole.run('Editor de Datos', 'editor', 'Lectura y modificación de registros en tablas de negocio y consola SQL.', 1);
    insertRole.run('Gestor de Usuarios', 'gestor-usuarios', 'Registro de nuevas cuentas, asignación de roles y activación.', 1);
    insertRole.run('Auditor', 'auditor', 'Supervisión de registros de auditoría, usuarios y consultas de solo lectura.', 1);
    insertRole.run('Visor', 'visor', 'Acceso básico de solo lectura a tablas autorizadas.', 1);
  }

  const permCount = db.prepare('SELECT COUNT(*) AS count FROM permissions').get() as { count: number };
  if (permCount.count === 0) {
    const insertPerm = db.prepare(
      'INSERT INTO permissions (code, name, category, description) VALUES (?, ?, ?, ?)'
    );
    const perms: [string, string, string, string][] = [
      ['db.read', 'Ver tablas y registros', 'Base de Datos', 'Explorar tablas de negocio y consultar registros.'],
      ['db.write', 'Editar registros', 'Base de Datos', 'Insertar, actualizar y eliminar filas mediante consultas parametrizadas.'],
      ['db.schema', 'Administrar esquema', 'Base de Datos', 'Crear nuevas tablas y definir columnas.'],
      ['db.sql', 'Consola SQL SELECT', 'Base de Datos', 'Ejecutar consultas de lectura SELECT sobre tablas de negocio.'],
      ['users.view', 'Ver usuarios', 'Usuarios', 'Consultar el directorio de cuentas registradas y su estado.'],
      ['users.create', 'Registrar usuarios', 'Usuarios', 'Crear cuentas nuevas manualmente desde el panel.'],
      ['users.edit', 'Editar usuarios y roles', 'Usuarios', 'Modificar rol asignado, nombre o estado (activo/pendiente/suspendido).'],
      ['users.delete', 'Eliminar usuarios', 'Usuarios', 'Dar de baja cuentas de usuario existentes.'],
      ['roles.manage', 'Administrar permisos', 'Seguridad', 'Crear roles y configurar permisos granulares y políticas de registro.'],
      ['audit.view', 'Ver auditoría', 'Seguridad', 'Inspeccionar el historial de accesos, cambios y operaciones.'],
      ['php.export', 'Exportar proyecto PHP', 'Proyecto PHP', 'Visualizar y descargar el código fuente PHP PDO completo.'],
    ];
    for (const p of perms) {
      insertPerm.run(...p);
    }

    const roles = db.prepare('SELECT id, slug FROM roles').all() as { id: number; slug: string }[];
    const allPerms = db.prepare('SELECT id, code FROM permissions').all() as { id: number; code: string }[];
    const permByCode = new Map(allPerms.map((p) => [p.code, p.id]));
    const assign = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)');

    const grants: Record<string, string[]> = {
      administrador: allPerms.map((p) => p.code),
      editor: ['db.read', 'db.write', 'db.sql', 'php.export'],
      'gestor-usuarios': ['users.view', 'users.create', 'users.edit', 'db.read', 'php.export'],
      auditor: ['db.read', 'db.sql', 'users.view', 'audit.view', 'php.export'],
      visor: ['db.read', 'php.export'],
    };

    for (const role of roles) {
      const codes = grants[role.slug] ?? [];
      for (const code of codes) {
        const permId = permByCode.get(code);
        if (permId) assign.run(role.id, permId);
      }
    }
  }

  const settingInsert = db.prepare('INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)');
  settingInsert.run('registration_mode', 'open');
  settingInsert.run('default_register_role_slug', 'visor');
}

function seedSampleBusinessTables(): void {
  // Las tablas de ejemplo predeterminadas fueron retiradas; el usuario crea o importa sus propias tablas.
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function createSession(userId: number): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt
  );
  return rawToken;
}

export function getUserDisplayIdentifier(user: {
  email?: string | null;
  username?: string | null;
  fullName?: string;
  full_name?: string;
}): string {
  if (user.email && user.email.trim()) return user.email.trim();
  if (user.username && user.username.trim()) return `@${user.username.trim()}`;
  return (user.fullName ?? user.full_name ?? '').trim() || 'usuario';
}

export function logAudit(
  userId: number | null,
  userEmail: string | null | undefined,
  action: string,
  target: string,
  details = ''
): void {
  const safeEmail = (userEmail ?? '').trim() || 'sin-correo';
  db.prepare(
    'INSERT INTO audit_logs (user_id, user_email, action, target, details) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, safeEmail, action, target, details);
}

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

export const ALL_SIDEBAR_SECTION_IDS: SidebarSectionId[] = [
  'overview',
  'dashboard',
  'database',
  'reports',
  'siloCalculator',
  'claimsCalls',
  'users',
  'registrations',
  'permissions',
  'audit',
  'php',
];

const SIDEBAR_SECTION_SET = new Set<string>(ALL_SIDEBAR_SECTION_IDS);

export function isSidebarSectionId(value: string): value is SidebarSectionId {
  return SIDEBAR_SECTION_SET.has(value);
}

export function isSidebarSectionPermitted(
  sectionId: SidebarSectionId,
  roleSlug: string,
  permissions: string[]
): boolean {
  switch (sectionId) {
    case 'overview':
    case 'siloCalculator':
      return true;
    case 'claimsCalls':
      return permissions.includes('claims.manage') || roleSlug === 'administrador';
    case 'dashboard':
    case 'database':
    case 'reports':
      return permissions.includes('db.read');
    case 'users':
      return permissions.includes('users.view');
    case 'registrations':
      return roleSlug === 'administrador';
    case 'permissions':
      return permissions.includes('roles.manage') || permissions.includes('users.view');
    case 'audit':
      return permissions.includes('audit.view') || roleSlug === 'administrador';
    case 'php':
      return permissions.includes('php.export');
    default:
      return false;
  }
}

export function parseSidebarSectionsJson(raw: string | null | undefined): SidebarSectionId[] | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return null;
    const valid = new Set(
      parsed.filter((item): item is SidebarSectionId => typeof item === 'string' && isSidebarSectionId(item))
    );
    return ALL_SIDEBAR_SECTION_IDS.filter((id) => valid.has(id));
  } catch {
    return null;
  }
}

export function computeEffectiveSidebarSections(
  roleSlug: string,
  permissions: string[],
  roleConfigured: SidebarSectionId[] | null,
  userConfigured: SidebarSectionId[] | null = null
): SidebarSectionId[] {
  const eligible = ALL_SIDEBAR_SECTION_IDS.filter((id) =>
    isSidebarSectionPermitted(id, roleSlug, permissions)
  );
  const selected = userConfigured !== null ? userConfigured : roleConfigured;
  if (selected === null) {
    return eligible;
  }
  const selectedSet = new Set<SidebarSectionId>(selected);
  if (roleSlug === 'administrador') {
    if (eligible.includes('overview')) selectedSet.add('overview');
    if (eligible.includes('permissions')) selectedSet.add('permissions');
  }
  return eligible.filter((id) => selectedSet.has(id));
}

export interface AuthenticatedUser {
  id: number;
  fullName: string;
  username: string | null;
  email: string | null;
  roleId: number;
  roleName: string;
  roleSlug: string;
  status: 'active' | 'pending' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string;
  permissions: string[];
  allowedSections: SidebarSectionId[];
  hasCustomSidebarAccess: boolean;
}

export function getUserWithPermissionsById(userId: number): AuthenticatedUser | null {
  const row = db
    .prepare(
      `SELECT u.id, u.full_name, u.username, u.email, u.role_id, u.status, u.last_login_at, u.created_at,
              u.sidebar_sections_json AS user_sidebar_sections_json,
              r.name AS role_name, r.slug AS role_slug, r.sidebar_sections_json AS role_sidebar_sections_json
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? LIMIT 1`
    )
    .get(userId) as
    | {
        id: number;
        full_name: string;
        username: string | null;
        email: string | null;
        role_id: number;
        status: 'active' | 'pending' | 'suspended';
        last_login_at: string | null;
        created_at: string;
        user_sidebar_sections_json: string | null;
        role_name: string;
        role_slug: string;
        role_sidebar_sections_json: string | null;
      }
    | undefined;

  if (!row) return null;

  const perms = db
    .prepare(
      `SELECT p.code
       FROM permissions p
       INNER JOIN role_permissions rp ON rp.permission_id = p.id
       WHERE rp.role_id = ?`
    )
    .all(row.role_id) as { code: string }[];

  const permissionCodes = perms.map((p) => p.code);
  const roleConfigured = parseSidebarSectionsJson(row.role_sidebar_sections_json);
  const userConfigured = parseSidebarSectionsJson(row.user_sidebar_sections_json);
  const allowedSections = computeEffectiveSidebarSections(
    row.role_slug,
    permissionCodes,
    roleConfigured,
    userConfigured
  );

  return {
    id: row.id,
    fullName: row.full_name,
    username: row.username ?? null,
    email: row.email ?? null,
    roleId: row.role_id,
    roleName: row.role_name,
    roleSlug: row.role_slug,
    status: row.status,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    permissions: permissionCodes,
    allowedSections,
    hasCustomSidebarAccess: userConfigured !== null,
  };
}

export function getSetting(key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? fallback;
}

export function setSetting(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(key, value);
}

const SIDEBAR_CUSTOM_TITLES_KEY = 'sidebar_custom_titles_json';

export function getSidebarCustomTitles(): Partial<Record<SidebarSectionId, string>> {
  const raw = getSetting(SIDEBAR_CUSTOM_TITLES_KEY, '');
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Partial<Record<SidebarSectionId, string>> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!isSidebarSectionId(k) || typeof v !== 'string') continue;
      const cleaned = v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 48);
      if (cleaned.length > 0) {
        out[k] = cleaned;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSidebarCustomTitles(
  rawTitles: unknown
): Partial<Record<SidebarSectionId, string>> {
  const out: Partial<Record<SidebarSectionId, string>> = {};
  if (rawTitles && typeof rawTitles === 'object' && !Array.isArray(rawTitles)) {
    for (const [k, v] of Object.entries(rawTitles as Record<string, unknown>)) {
      if (!isSidebarSectionId(k) || typeof v !== 'string') continue;
      const cleaned = v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 48);
      if (cleaned.length > 0) {
        out[k] = cleaned;
      }
    }
  }
  setSetting(SIDEBAR_CUSTOM_TITLES_KEY, JSON.stringify(out));
  return out;
}

export function getApplicationTables(): {
  name: string;
  rowCount: number;
  columns: { name: string; type: string; notnull: boolean; pk: boolean; unique: boolean }[];
}[] {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
    )
    .all() as { name: string }[];

  const result: {
    name: string;
    rowCount: number;
    columns: { name: string; type: string; notnull: boolean; pk: boolean; unique: boolean }[];
  }[] = [];

  for (const t of tables) {
    if (INTERNAL_TABLES.has(t.name.toLowerCase())) continue;
    const safeName = quoteIdent(t.name);
    const countRow = db.prepare(`SELECT COUNT(*) AS count FROM ${safeName}`).get() as { count: number };
    const cols = db.prepare(`PRAGMA table_info(${safeName})`).all() as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }[];

    const uniqueCols = new Set<string>();
    const indexes = db.prepare(`PRAGMA index_list(${safeName})`).all() as {
      name: string;
      unique: number;
    }[];
    for (const idx of indexes) {
      if (idx.unique === 1 && isValidIdentifier(idx.name)) {
        const idxCols = db.prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`).all() as {
          name: string;
        }[];
        if (idxCols.length === 1 && idxCols[0].name) {
          uniqueCols.add(idxCols[0].name);
        }
      }
    }

    result.push({
      name: t.name,
      rowCount: countRow.count,
      columns: cols.map((c) => ({
        name: c.name,
        type: c.type || 'TEXT',
        notnull: c.notnull === 1,
        pk: c.pk === 1,
        unique: uniqueCols.has(c.name),
      })),
    });
  }

  return result;
}

export function isValidIdentifier(ident: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(ident);
}

export function quoteIdent(ident: string): string {
  if (!isValidIdentifier(ident)) {
    throw new Error('Identificador SQL inválido.');
  }
  return `"${ident}"`;
}
