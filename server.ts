import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import JSZip from 'jszip';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  ALL_SIDEBAR_SECTION_IDS,
  type AuthenticatedUser,
  computeEffectiveSidebarSections,
  createSession,
  db,
  getApplicationTables,
  getAppUpdateState,
  getSetting,
  getSidebarCustomTitles,
  getUserDisplayIdentifier,
  getUserWithPermissionsById,
  hashPassword,
  hashToken,
  initDatabase,
  INTERNAL_TABLES,
  isSidebarSectionId,
  isSidebarSectionPermitted,
  isValidIdentifier,
  logAudit,
  parseSidebarSectionsJson,
  quoteIdent,
  runNonDestructiveAppUpdate,
  saveSidebarCustomTitles,
  setSetting,
  type SidebarSectionId,
  verifyPassword,
} from './server/db.ts';
import { getPhpProjectFiles, type PhpDriver } from './server/phpProjectTemplates.ts';
import {
  generateSqlBackup,
  INTERNAL_BACKUP_TABLE_ORDER,
  type SqlBackupDialect,
  type SqlBackupScope,
} from './server/sqlExport.ts';
import {
  buildApacheBridgePhpScript,
  getLatestExportFile,
  getPhpMyAdminConfigPublic,
  savePhpMyAdminConfig,
  startPhpMyAdminBackgroundSync,
  syncDatabasesToPhpMyAdmin,
  testPhpMyAdminConnection,
  triggerAutoExportToPhpMyAdmin,
} from './server/phpmyadminSync.ts';
import {
  evaluateExcelFormula,
  type TableCalculatedColumn,
} from './src/lib/excelFormula.ts';

initDatabase();
startPhpMyAdminBackgroundSync();
startScheduledDatabaseBackupWorker();

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  realAdmin?: AuthenticatedUser;
  rawToken?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,38}[a-z0-9]$|^[a-z0-9]{2,40}$/;
const ALLOWED_COLUMN_TYPES = new Set(['TEXT', 'INTEGER', 'REAL', 'BOOLEAN', 'DATETIME']);

function generateUniqueUsername(fullName: string): string {
  const base =
    fullName
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9._-]+/g, '_')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, 30) || 'usuario';
  const normalizedBase = base.length < 2 ? `usr_${base}` : base;

  let candidate = normalizedBase;
  let suffix = 1;
  while (
    db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ? LIMIT 1')
      .get(candidate, candidate)
  ) {
    candidate = `${normalizedBase.slice(0, 32)}_${suffix++}`;
  }
  return candidate;
}

function timingSafeTextEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

const rateLimitStore = new Map<string, number[]>();

function checkRateLimit(bucketKey: string, maxAttempts: number, windowMs: number): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (rateLimitStore.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxAttempts) {
    rateLimitStore.set(bucketKey, recent);
    return false;
  }
  recent.push(now);
  rateLimitStore.set(bucketKey, recent);
  if (rateLimitStore.size > 2000) {
    for (const [k, list] of rateLimitStore.entries()) {
      if (list.every((ts) => ts <= cutoff)) {
        rateLimitStore.delete(k);
      }
    }
  }
  return true;
}

function validatePasswordStrength(password: string): string | null {
  if (
    password.length < 8 ||
    password.length > 128 ||
    !/[A-Za-z]/.test(password) ||
    !/\d/.test(password)
  ) {
    return 'La contraseña debe tener entre 8 y 128 caracteres, incluyendo letras y números.';
  }
  return null;
}

function countAdmins(): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE r.slug = 'administrador'`
    )
    .get() as { count: number };
  return row.count;
}

function countActiveAdmins(): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE r.slug = 'administrador' AND u.status = 'active'`
    )
    .get() as { count: number };
  return row.count;
}

interface VerifiedTokenContext {
  user: AuthenticatedUser;
  realAdmin?: AuthenticatedUser;
}

function verifySessionToken(rawToken: string): VerifiedTokenContext | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const session = db
    .prepare(
      'SELECT user_id, impersonated_user_id, expires_at FROM sessions WHERE token_hash = ? LIMIT 1'
    )
    .get(tokenHash) as
    | { user_id: number; impersonated_user_id: number | null; expires_at: string }
    | undefined;

  if (!session || new Date(session.expires_at).getTime() < Date.now()) {
    if (session) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
    return null;
  }

  const realUser = getUserWithPermissionsById(session.user_id);
  if (!realUser || realUser.status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  if (session.impersonated_user_id) {
    if (realUser.roleSlug !== 'administrador') {
      db.prepare('UPDATE sessions SET impersonated_user_id = NULL WHERE token_hash = ?').run(
        tokenHash
      );
      return { user: realUser };
    }
    const impersonated = getUserWithPermissionsById(session.impersonated_user_id);
    if (!impersonated || impersonated.status !== 'active') {
      db.prepare('UPDATE sessions SET impersonated_user_id = NULL WHERE token_hash = ?').run(
        tokenHash
      );
      return { user: realUser };
    }
    return { user: impersonated, realAdmin: realUser };
  }

  return { user: realUser };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sesión requerida. Inicia sesión para continuar.' });
    return;
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'Token de sesión inválido.' });
    return;
  }

  const verified = verifySessionToken(rawToken);
  if (!verified) {
    res.status(401).json({ error: 'Tu sesión ha expirado o es inválida. Vuelve a iniciar sesión.' });
    return;
  }

  req.user = verified.user;
  if (verified.realAdmin) {
    req.realAdmin = verified.realAdmin;
  }
  req.rawToken = rawToken;
  next();
}

function requirePermission(code: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Sesión requerida.' });
      return;
    }
    if (!req.user.permissions.includes(code)) {
      res.status(403).json({ error: `No tienes el permiso requerido (${code}).` });
      return;
    }
    next();
  };
}

function requireAnyPermission(codes: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Sesión requerida.' });
      return;
    }
    if (!codes.some((c) => req.user!.permissions.includes(c))) {
      res.status(403).json({ error: 'Permisos insuficientes para acceder a este recurso.' });
      return;
    }
    next();
  };
}

function requireSection(sectionId: SidebarSectionId) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Sesión requerida.' });
      return;
    }
    if (!req.user.allowedSections.includes(sectionId)) {
      res.status(403).json({
        error: 'Tu cuenta no tiene acceso habilitado a este apartado de la barra lateral.',
      });
      return;
    }
    next();
  };
}

function requireAnySection(sectionIds: SidebarSectionId[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Sesión requerida.' });
      return;
    }
    if (!sectionIds.some((id) => req.user!.allowedSections.includes(id))) {
      res.status(403).json({
        error: 'Tu cuenta no tiene acceso habilitado a este apartado de la barra lateral.',
      });
      return;
    }
    next();
  };
}

function getRolePermissionCodes(roleId: number): string[] {
  const rows = db
    .prepare(
      `SELECT p.code
       FROM permissions p
       INNER JOIN role_permissions rp ON rp.permission_id = p.id
       WHERE rp.role_id = ?`
    )
    .all(roleId) as { code: string }[];
  return rows.map((r) => r.code);
}

function requireAdminRole(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Sesión requerida.' });
    return;
  }
  if (req.user.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el rol Administrador puede gestionar las solicitudes de registro.',
    });
    return;
  }
  next();
}

function countPendingRegistrations(): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM users WHERE status = 'pending'")
    .get() as { count: number };
  return row.count;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// ==================== AUTH ROUTES ====================

app.get('/api/auth/status', (_req, res) => {
  const adminCount = countAdmins();
  const hasEnvPasscode = getEnvAdminPasscode().length > 0;
  res.json({
    needsBootstrap: adminCount === 0,
    hasEnvPasscode,
    registrationMode: getSetting('registration_mode', 'open'),
  });
});

app.post('/api/auth/bootstrap', (req, res) => {
  if (countAdmins() > 0) {
    res.status(409).json({ error: 'El administrador inicial ya ha sido configurado.' });
    return;
  }

  const fullName = String(req.body?.fullName ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');

  if (fullName.length < 2 || fullName.length > 80) {
    res.status(422).json({ error: 'El nombre completo debe tener entre 2 y 80 caracteres.' });
    return;
  }
  if (!EMAIL_RE.test(email)) {
    res.status(422).json({ error: 'Introduce un correo electrónico válido.' });
    return;
  }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    res.status(422).json({
      error: 'La contraseña debe tener al menos 8 caracteres, incluyendo letras y números.',
    });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(email);
  if (existing) {
    res.status(409).json({ error: 'Este correo electrónico ya está en uso.' });
    return;
  }

  const adminRole = db
    .prepare("SELECT id FROM roles WHERE slug = 'administrador' LIMIT 1")
    .get() as { id: number } | undefined;

  if (!adminRole) {
    res.status(500).json({ error: 'Rol de administrador no disponible.' });
    return;
  }

  const envPasscode = getEnvAdminPasscode();
  const effectivePassword = envPasscode.length > 0 ? envPasscode : password;

  const info = db
    .prepare(
      `INSERT INTO users (full_name, email, password_hash, role_id, status, last_login_at)
       VALUES (?, ?, ?, ?, 'active', datetime('now'))`
    )
    .run(fullName, email, hashPassword(effectivePassword), adminRole.id);

  const userId = Number(info.lastInsertRowid);
  const token = createSession(userId);
  const user = getUserWithPermissionsById(userId);
  logAudit(userId, email, 'admin.bootstrap', 'users', 'Administrador inicial reclamado');

  res.status(201).json({ token, user });
});

interface ShareLinkRow {
  id: number;
  token_hash: string;
  token_preview: string;
  label: string;
  link_type: 'invite' | 'access';
  role_id: number | null;
  role_name?: string | null;
  role_slug?: string | null;
  auto_activate: number;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: number;
  created_at: string;
}

function validateInviteToken(rawToken: string):
  | {
      ok: true;
      invite: ShareLinkRow;
      roleId: number;
      roleName: string;
      remainingUses: number | null;
    }
  | { ok: false; status: number; error: string } {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 16 || trimmed.length > 128) {
    return { ok: false, status: 404, error: 'El enlace de invitación no es válido.' };
  }

  const tokenHash = hashToken(trimmed);
  const invite = db
    .prepare(
      `SELECT sl.*, r.name AS role_name, r.slug AS role_slug
       FROM share_links sl
       LEFT JOIN roles r ON r.id = sl.role_id
       WHERE sl.token_hash = ? AND sl.link_type = 'invite'
       LIMIT 1`
    )
    .get(tokenHash) as unknown as ShareLinkRow | undefined;

  if (!invite) {
    return { ok: false, status: 404, error: 'El enlace de invitación no existe o fue eliminado.' };
  }
  if (invite.revoked_at) {
    return { ok: false, status: 410, error: 'Este enlace de invitación fue revocado.' };
  }
  if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: 'Este enlace de invitación ha caducado.' };
  }
  if (invite.max_uses !== null && invite.uses_count >= invite.max_uses) {
    return {
      ok: false,
      status: 410,
      error: 'Este enlace de invitación ya alcanzó el límite máximo de usos.',
    };
  }

  let resolvedRoleId = invite.role_id;
  let resolvedRoleName = invite.role_name;
  if (!resolvedRoleId || !resolvedRoleName) {
    const visor = db
      .prepare("SELECT id, name FROM roles WHERE slug = 'visor' LIMIT 1")
      .get() as { id: number; name: string } | undefined;
    if (!visor) {
      return { ok: false, status: 500, error: 'No hay un rol válido disponible.' };
    }
    resolvedRoleId = visor.id;
    resolvedRoleName = visor.name;
  }

  const remainingUses =
    invite.max_uses === null ? null : Math.max(0, invite.max_uses - invite.uses_count);

  return {
    ok: true,
    invite,
    roleId: resolvedRoleId,
    roleName: resolvedRoleName,
    remainingUses,
  };
}

app.get('/api/auth/invite/:token', (req, res) => {
  const check = validateInviteToken(String(req.params.token ?? ''));
  if (!check.ok) {
    res.status(check.status).json({ valid: false, error: check.error });
    return;
  }
  res.json({
    valid: true,
    label: check.invite.label,
    roleName: check.roleName,
    autoActivate: Boolean(check.invite.auto_activate),
    expiresAt: check.invite.expires_at,
    remainingUses: check.remainingUses,
  });
});

app.post('/api/auth/register', (req, res) => {
  const inviteToken = String(req.body?.inviteToken ?? '').trim();
  const mode = getSetting('registration_mode', 'open');

  if (!inviteToken && mode === 'closed') {
    res.status(403).json({ error: 'El registro público está deshabilitado por el administrador.' });
    return;
  }

  const fullName = String(req.body?.fullName ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');

  if (fullName.length < 2 || fullName.length > 80) {
    res.status(422).json({ error: 'El nombre completo debe tener entre 2 y 80 caracteres.' });
    return;
  }
  if (!EMAIL_RE.test(email)) {
    res.status(422).json({ error: 'Introduce un correo electrónico válido.' });
    return;
  }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    res.status(422).json({
      error: 'La contraseña debe tener al menos 8 caracteres, incluyendo letras y números.',
    });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(email);
  if (existing) {
    res.status(409).json({ error: 'Ya existe una cuenta registrada con este correo electrónico.' });
    return;
  }

  let targetRoleId: number;
  let status: 'active' | 'pending';
  let redeemedInviteId: number | null = null;
  let redeemedInviteLabel = '';

  if (inviteToken) {
    const inviteCheck = validateInviteToken(inviteToken);
    if (!inviteCheck.ok) {
      res.status(inviteCheck.status).json({ error: inviteCheck.error });
      return;
    }
    targetRoleId = inviteCheck.roleId;
    status = inviteCheck.invite.auto_activate ? 'active' : 'pending';
    redeemedInviteId = inviteCheck.invite.id;
    redeemedInviteLabel = inviteCheck.invite.label;
  } else {
    const defaultSlug = getSetting('default_register_role_slug', 'visor');
    let role = db.prepare('SELECT id FROM roles WHERE slug = ? LIMIT 1').get(defaultSlug) as
      | { id: number }
      | undefined;
    if (!role || defaultSlug === 'administrador') {
      role = db.prepare("SELECT id FROM roles WHERE slug = 'visor' LIMIT 1").get() as { id: number };
    }
    targetRoleId = role.id;
    status = mode === 'approval' ? 'pending' : 'active';
  }

  let userId = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (redeemedInviteId !== null) {
      const updateResult = db
        .prepare(
          `UPDATE share_links
           SET uses_count = uses_count + 1
           WHERE id = ?
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)
             AND (max_uses IS NULL OR uses_count < max_uses)`
        )
        .run(redeemedInviteId, new Date().toISOString());

      if (Number(updateResult.changes) === 0) {
        db.exec('ROLLBACK');
        res.status(410).json({ error: 'El enlace de invitación ya no está disponible.' });
        return;
      }
    }

    const info = db
      .prepare(
        `INSERT INTO users (full_name, email, password_hash, role_id, status, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        fullName,
        email,
        hashPassword(password),
        targetRoleId,
        status,
        status === 'active' ? new Date().toISOString() : null
      );

    userId = Number(info.lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    const message = err instanceof Error ? err.message : 'No se pudo completar el registro.';
    res.status(422).json({ error: message });
    return;
  }

  logAudit(
    userId,
    email,
    redeemedInviteId !== null ? 'auth.invite.redeem' : 'user.register',
    `users/${userId}`,
    redeemedInviteId !== null
      ? `Registro mediante enlace #${redeemedInviteId}${redeemedInviteLabel ? ` (${redeemedInviteLabel})` : ''} · estado ${status}`
      : `Registro con estado ${status}`
  );

  if (status === 'pending') {
    res.status(201).json({
      pendingApproval: true,
      message: 'Cuenta registrada correctamente. Un administrador debe aprobar tu acceso antes de iniciar sesión.',
    });
    return;
  }

  const token = createSession(userId);
  const user = getUserWithPermissionsById(userId);
  res.status(201).json({ token, user });
});

app.post('/api/auth/login', (req, res) => {
  const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');

  if (!identifier || !password) {
    res.status(422).json({ error: 'Introduce tu correo electrónico (o usuario) y contraseña.' });
    return;
  }

  const row = db
    .prepare(
      `SELECT u.id, u.full_name, u.username, u.email, u.password_hash, u.status, r.slug AS role_slug
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE (u.email IS NOT NULL AND LOWER(u.email) = ?)
          OR (u.username IS NOT NULL AND LOWER(u.username) = ?)
       LIMIT 1`
    )
    .get(identifier, identifier) as
    | {
        id: number;
        full_name: string;
        username: string | null;
        email: string | null;
        password_hash: string;
        status: string;
        role_slug: string;
      }
    | undefined;

  if (!row) {
    res.status(401).json({ error: 'Credenciales de acceso incorrectas.' });
    return;
  }

  const actorLabel = getUserDisplayIdentifier(row);
  const envPasscode = getEnvAdminPasscode();
  const isPasswordValid =
    row.role_slug === 'administrador' && envPasscode.length > 0
      ? timingSafeTextEqual(password, envPasscode)
      : verifyPassword(password, row.password_hash);

  if (!isPasswordValid) {
    logAudit(row.id, actorLabel, 'auth.failed', 'session', 'Intento de acceso con contraseña inválida');
    res.status(401).json({ error: 'Credenciales de acceso incorrectas.' });
    return;
  }

  if (row.status === 'pending') {
    res.status(403).json({ error: 'Tu cuenta está pendiente de aprobación por un administrador.' });
    return;
  }
  if (row.status === 'suspended') {
    res.status(403).json({ error: 'Tu cuenta ha sido suspendida. Contacta al administrador.' });
    return;
  }

  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(row.id);
  const token = createSession(row.id);
  const user = getUserWithPermissionsById(row.id);
  logAudit(row.id, actorLabel, 'auth.login', 'session', 'Inicio de sesión verificado');

  res.json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    user: req.user,
    sidebarTitles: getSidebarCustomTitles(),
    pendingRegistrationsCount:
      req.user!.roleSlug === 'administrador' ? countPendingRegistrations() : 0,
    impersonatedBy: req.realAdmin
      ? {
          id: req.realAdmin.id,
          fullName: req.realAdmin.fullName,
          username: req.realAdmin.username,
          email: req.realAdmin.email,
        }
      : null,
  });
});

app.post('/api/auth/impersonate', requireAuth, (req: AuthedRequest, res) => {
  const realActor = req.realAdmin ?? req.user!;
  if (realActor.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el administrador tiene habilitada la opción de ver como otro usuario.',
    });
    return;
  }

  const targetUserId = Number(req.body?.userId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    res.status(422).json({ error: 'Usuario de destino inválido.' });
    return;
  }

  if (targetUserId === realActor.id) {
    res.status(422).json({ error: 'Ya te encuentras navegando con tu cuenta de administrador.' });
    return;
  }

  const targetUser = getUserWithPermissionsById(targetUserId);
  if (!targetUser) {
    res.status(404).json({ error: 'El usuario seleccionado no existe.' });
    return;
  }

  if (targetUser.status !== 'active') {
    res.status(422).json({
      error: 'Solo puedes ver el sistema como un usuario con estado activo.',
    });
    return;
  }

  db.prepare('UPDATE sessions SET impersonated_user_id = ? WHERE token_hash = ?').run(
    targetUser.id,
    hashToken(req.rawToken!)
  );

  logAudit(
    realActor.id,
    getUserDisplayIdentifier(realActor),
    'auth.impersonate.start',
    `users/${targetUser.id}`,
    `Vista iniciada como ${getUserDisplayIdentifier(targetUser)} (${targetUser.roleName})`
  );

  res.json({
    user: targetUser,
    impersonatedBy: {
      id: realActor.id,
      fullName: realActor.fullName,
      username: realActor.username,
      email: realActor.email,
    },
  });
});

app.post('/api/auth/impersonate/stop', requireAuth, (req: AuthedRequest, res) => {
  const realActor = req.realAdmin ?? req.user!;
  if (req.realAdmin && req.rawToken) {
    db.prepare('UPDATE sessions SET impersonated_user_id = NULL WHERE token_hash = ?').run(
      hashToken(req.rawToken)
    );
    logAudit(
      realActor.id,
      getUserDisplayIdentifier(realActor),
      'auth.impersonate.stop',
      `users/${req.user!.id}`,
      `Finalizó vista como ${getUserDisplayIdentifier(req.user!)}`
    );
  }
  res.json({ user: realActor, impersonatedBy: null });
});

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  if (req.rawToken) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(req.rawToken));
  }
  const actor = req.realAdmin ?? req.user;
  if (actor) {
    logAudit(actor.id, getUserDisplayIdentifier(actor), 'auth.logout', 'session', 'Cierre de sesión');
  }
  res.json({ ok: true });
});

app.post('/api/auth/forgot-password', (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(`forgot:${clientIp}`, 12, 15 * 60 * 1000)) {
    res.status(429).json({
      error: 'Demasiadas solicitudes de recuperación seguidas. Inténtalo de nuevo en unos minutos.',
    });
    return;
  }

  const identifier = String(req.body?.identifier ?? '').trim().toLowerCase().replace(/^@+/, '');
  const note = String(req.body?.note ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);

  if (!identifier || identifier.length > 120) {
    res.status(422).json({ error: 'Introduce tu correo electrónico o nombre de usuario.' });
    return;
  }

  const genericMessage =
    'Si existe una cuenta activa con ese correo o usuario, se ha registrado tu solicitud de recuperación. Un administrador podrá enviarte un enlace de restablecimiento o asignarte una contraseña temporal.';

  const userRow = db
    .prepare(
      `SELECT u.id, u.full_name, u.username, u.email, u.status, r.slug AS role_slug
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE (u.email IS NOT NULL AND LOWER(u.email) = ?)
          OR (u.username IS NOT NULL AND LOWER(u.username) = ?)
       LIMIT 1`
    )
    .get(identifier, identifier) as
    | {
        id: number;
        full_name: string;
        username: string | null;
        email: string | null;
        status: string;
        role_slug: string;
      }
    | undefined;

  if (userRow && userRow.status === 'active') {
    const existingRecent = db
      .prepare(
        `SELECT id FROM password_reset_requests
         WHERE user_id = ? AND status = 'pending'
           AND created_at >= datetime('now', '-10 minutes')
         LIMIT 1`
      )
      .get(userRow.id) as { id: number } | undefined;

    if (existingRecent) {
      if (note) {
        db.prepare('UPDATE password_reset_requests SET note = ? WHERE id = ?').run(
          note,
          existingRecent.id
        );
      }
    } else {
      db.prepare(
        `INSERT INTO password_reset_requests (user_id, identifier_submitted, note, status)
         VALUES (?, ?, ?, 'pending')`
      ).run(userRow.id, identifier, note);

      logAudit(
        userRow.id,
        getUserDisplayIdentifier(userRow),
        'auth.password_reset.request',
        `users/${userRow.id}`,
        note ? `Solicitud de recuperación: ${note}` : 'Solicitud de recuperación de contraseña'
      );
    }
  }

  res.json({ ok: true, message: genericMessage });
});

interface ResetTokenJoinedRow {
  id: number;
  user_id: number;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  full_name: string;
  username: string | null;
  email: string | null;
  user_status: string;
  role_slug: string;
}

function lookupResetToken(rawToken: string):
  | { ok: true; row: ResetTokenJoinedRow }
  | { ok: false; status: number; error: string } {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 16 || trimmed.length > 128) {
    return { ok: false, status: 404, error: 'El código o enlace de recuperación no es válido.' };
  }

  const row = db
    .prepare(
      `SELECT prt.id, prt.user_id, prt.expires_at, prt.used_at, prt.revoked_at,
              u.full_name, u.username, u.email, u.status AS user_status, r.slug AS role_slug
       FROM password_reset_tokens prt
       INNER JOIN users u ON u.id = prt.user_id
       INNER JOIN roles r ON r.id = u.role_id
       WHERE prt.token_hash = ?
       LIMIT 1`
    )
    .get(hashToken(trimmed)) as ResetTokenJoinedRow | undefined;

  if (!row) {
    return { ok: false, status: 404, error: 'El enlace de recuperación no existe o no es válido.' };
  }
  if (row.revoked_at) {
    return { ok: false, status: 410, error: 'Este enlace de recuperación fue revocado.' };
  }
  if (row.used_at) {
    return { ok: false, status: 410, error: 'Este enlace de recuperación ya fue utilizado.' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: 'Este enlace de recuperación ha caducado.' };
  }
  if (row.user_status !== 'active') {
    return { ok: false, status: 403, error: 'La cuenta de usuario no está activa.' };
  }
  if (row.role_slug === 'administrador' && getEnvAdminPasscode().length > 0) {
    return {
      ok: false,
      status: 409,
      error: 'La clave de administrador está gestionada por la variable de entorno ADMIN_PASSCODE del servidor.',
    };
  }

  return { ok: true, row };
}

app.get('/api/auth/reset-password/:token', (req, res) => {
  const check = lookupResetToken(String(req.params.token ?? ''));
  if (!check.ok) {
    res.status(check.status).json({ valid: false, error: check.error });
    return;
  }

  res.json({
    valid: true,
    userDisplayName: check.row.full_name,
    userIdentifier: getUserDisplayIdentifier(check.row),
    expiresAt: check.row.expires_at,
  });
});

app.post('/api/auth/reset-password', (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(`reset:${clientIp}`, 15, 15 * 60 * 1000)) {
    res.status(429).json({
      error: 'Demasiados intentos de restablecimiento. Espera unos minutos e inténtalo de nuevo.',
    });
    return;
  }

  const rawToken = String(req.body?.token ?? '').trim();
  const newPassword = String(req.body?.newPassword ?? '');

  const pwdError = validatePasswordStrength(newPassword);
  if (pwdError) {
    res.status(422).json({ error: pwdError });
    return;
  }

  const nowIso = new Date().toISOString();
  let updatedRow: ResetTokenJoinedRow | null = null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const check = lookupResetToken(rawToken);
    if (!check.ok) {
      db.exec('ROLLBACK');
      res.status(check.status).json({ error: check.error });
      return;
    }

    const consume = db
      .prepare(
        `UPDATE password_reset_tokens
         SET used_at = ?
         WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`
      )
      .run(nowIso, check.row.id);

    if (Number(consume.changes) !== 1) {
      db.exec('ROLLBACK');
      res.status(410).json({ error: 'Este enlace de recuperación ya no está disponible.' });
      return;
    }

    db.prepare(
      `UPDATE password_reset_tokens
       SET revoked_at = ?
       WHERE user_id = ? AND id != ? AND used_at IS NULL AND revoked_at IS NULL`
    ).run(nowIso, check.row.user_id, check.row.id);

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(newPassword),
      check.row.user_id
    );

    db.prepare(
      `UPDATE password_reset_requests
       SET status = 'resolved', resolved_at = ?
       WHERE user_id = ? AND status = 'pending'`
    ).run(nowIso, check.row.user_id);

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(check.row.user_id);

    updatedRow = check.row;
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    const message = err instanceof Error ? err.message : 'No se pudo restablecer la contraseña.';
    res.status(500).json({ error: message });
    return;
  }

  if (updatedRow) {
    logAudit(
      updatedRow.user_id,
      getUserDisplayIdentifier(updatedRow),
      'auth.password_reset.complete',
      `users/${updatedRow.user_id}`,
      'Contraseña restablecida mediante enlace de recuperación'
    );
  }

  res.json({
    ok: true,
    message: 'Tu contraseña se ha actualizado correctamente. Ya puedes iniciar sesión.',
  });
});

app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
  if (req.realAdmin) {
    res.status(403).json({
      error: 'Finaliza la vista de usuario antes de cambiar la contraseña.',
    });
    return;
  }

  if (req.user!.roleSlug === 'administrador' && getEnvAdminPasscode().length > 0) {
    res.status(409).json({
      error: 'La contraseña de administrador se gestiona desde la variable ADMIN_PASSCODE del servidor.',
    });
    return;
  }

  const currentPassword = String(req.body?.currentPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');

  if (!currentPassword) {
    res.status(422).json({ error: 'Introduce tu contraseña actual.' });
    return;
  }

  const pwdError = validatePasswordStrength(newPassword);
  if (pwdError) {
    res.status(422).json({ error: pwdError });
    return;
  }

  if (currentPassword === newPassword) {
    res.status(422).json({ error: 'La nueva contraseña debe ser distinta a la contraseña actual.' });
    return;
  }

  const userRow = db
    .prepare('SELECT id, password_hash FROM users WHERE id = ? LIMIT 1')
    .get(req.user!.id) as { id: number; password_hash: string } | undefined;

  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    res.status(401).json({ error: 'La contraseña actual no es correcta.' });
    return;
  }

  const currentTokenHash = req.rawToken ? hashToken(req.rawToken) : '';
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    req.user!.id
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
    req.user!.id,
    currentTokenHash
  );

  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'auth.password_change',
    `users/${req.user!.id}`,
    'Cambio voluntario de contraseña'
  );

  res.json({ ok: true });
});

// ==================== OVERVIEW ====================

app.get('/api/overview', requireAuth, (req: AuthedRequest, res) => {
  const tables = getApplicationTables();
  const totalRows = tables.reduce((acc, t) => acc + t.rowCount, 0);
  const userStats = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended
       FROM users`
    )
    .get() as { total: number; active: number; pending: number; suspended: number };

  const rolesCount = (db.prepare('SELECT COUNT(*) AS c FROM roles').get() as { c: number }).c;
  const permissionsCount = (db.prepare('SELECT COUNT(*) AS c FROM permissions').get() as { c: number }).c;

  const recentLogs = req.user!.permissions.includes('audit.view')
    ? db
        .prepare(
          'SELECT id, user_email, action, target, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 6'
        )
        .all()
    : [];

  const backupSummary = req.user!.permissions.includes('db.read')
    ? (() => {
        const s = getBackupStatusSummary();
        return {
          interval: s.interval,
          lastBackupAt: s.lastBackupAt,
          isOverdue: s.isOverdue,
        };
      })()
    : undefined;

  res.json({
    tablesCount: tables.length,
    totalRows,
    users: {
      total: userStats.total ?? 0,
      active: userStats.active ?? 0,
      pending: userStats.pending ?? 0,
      suspended: userStats.suspended ?? 0,
    },
    rolesCount,
    permissionsCount,
    tables: tables.map((t) => ({ name: t.name, rowCount: t.rowCount, columnCount: t.columns.length })),
    recentLogs,
    backupStatus: backupSummary,
  });
});

// ==================== USERS MANAGEMENT ====================

app.get(
  '/api/users',
  requireAuth,
  requirePermission('users.view'),
  requireSection('users'),
  (req: AuthedRequest, res) => {
    const rawUsers = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.role_id, u.status, u.last_login_at, u.created_at,
                u.sidebar_sections_json AS user_sidebar_sections_json,
                r.name AS role_name, r.slug AS role_slug, r.sidebar_sections_json AS role_sidebar_sections_json
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         ORDER BY u.id DESC`
      )
      .all() as {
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
    }[];

    const rolePermsCache = new Map<number, string[]>();
    const users = rawUsers.map((u) => {
      let rolePerms = rolePermsCache.get(u.role_id);
      if (!rolePerms) {
        rolePerms = getRolePermissionCodes(u.role_id);
        rolePermsCache.set(u.role_id, rolePerms);
      }
      const roleConfigured = parseSidebarSectionsJson(u.role_sidebar_sections_json);
      const userConfigured = parseSidebarSectionsJson(u.user_sidebar_sections_json);
      const roleSidebarSections = computeEffectiveSidebarSections(
        u.role_slug,
        rolePerms,
        roleConfigured,
        null
      );
      const effectiveSidebarSections = computeEffectiveSidebarSections(
        u.role_slug,
        rolePerms,
        roleConfigured,
        userConfigured
      );

      return {
        id: u.id,
        full_name: u.full_name,
        username: u.username,
        email: u.email,
        role_id: u.role_id,
        role_name: u.role_name,
        role_slug: u.role_slug,
        status: u.status,
        last_login_at: u.last_login_at,
        created_at: u.created_at,
        sidebar_sections: userConfigured,
        effective_sidebar_sections: effectiveSidebarSections,
        role_sidebar_sections: roleSidebarSections,
        role_permissions: rolePerms,
      };
    });

    const rolesRaw = db
      .prepare('SELECT id, name, slug, sidebar_sections_json FROM roles ORDER BY id ASC')
      .all() as { id: number; name: string; slug: string; sidebar_sections_json: string | null }[];

    const roles = rolesRaw.map((r) => {
      let rolePerms = rolePermsCache.get(r.id);
      if (!rolePerms) {
        rolePerms = getRolePermissionCodes(r.id);
        rolePermsCache.set(r.id, rolePerms);
      }
      const roleConfigured = parseSidebarSectionsJson(r.sidebar_sections_json);
      return {
        id: r.id,
        name: r.name,
        slug: r.slug,
        sidebarSections: roleConfigured,
        effectiveSidebarSections: computeEffectiveSidebarSections(
          r.slug,
          rolePerms,
          roleConfigured,
          null
        ),
        permissions: rolePerms,
      };
    });

    res.json({
      users,
      roles,
      canCreateWithoutEmail: req.user!.roleSlug === 'administrador',
    });
  }
);

app.post(
  '/api/users',
  requireAuth,
  requirePermission('users.create'),
  requireSection('users'),
  (req: AuthedRequest, res) => {
  const isAdmin = req.user!.roleSlug === 'administrador';
  const fullName = String(req.body?.fullName ?? '').trim();
  const rawEmail = String(req.body?.email ?? '').trim().toLowerCase();
  const rawUsername = String(req.body?.username ?? '').trim().toLowerCase().replace(/^@+/, '');
  const withoutEmail = Boolean(req.body?.withoutEmail);
  const password = String(req.body?.password ?? '');
  const roleId = Number(req.body?.roleId);
  const status = String(req.body?.status ?? 'active');

  if (fullName.length < 2 || fullName.length > 80) {
    res.status(422).json({ error: 'El nombre debe tener entre 2 y 80 caracteres.' });
    return;
  }

  if ((withoutEmail || rawEmail === '') && !isAdmin) {
    res.status(403).json({
      error: 'Solo el administrador puede crear usuarios sin correo electrónico obligatorio.',
    });
    return;
  }

  let emailToStore: string | null = null;
  if (!withoutEmail && rawEmail !== '') {
    if (!EMAIL_RE.test(rawEmail)) {
      res.status(422).json({ error: 'Correo electrónico inválido.' });
      return;
    }
    const existingEmail = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1')
      .get(rawEmail);
    if (existingEmail) {
      res.status(409).json({ error: 'Ya existe un usuario con ese correo electrónico.' });
      return;
    }
    emailToStore = rawEmail;
  } else if (!withoutEmail && rawEmail === '' && !isAdmin) {
    res.status(422).json({ error: 'El correo electrónico es obligatorio.' });
    return;
  }

  let usernameToStore: string | null = null;
  if (rawUsername !== '') {
    if (!USERNAME_RE.test(rawUsername)) {
      res.status(422).json({
        error:
          'El nombre de usuario debe tener entre 2 y 40 caracteres (letras, números, punto, guion o guion bajo).',
      });
      return;
    }
    const existingUsername = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ? LIMIT 1')
      .get(rawUsername, rawUsername);
    if (existingUsername) {
      res.status(409).json({ error: 'Ese nombre de usuario ya está en uso.' });
      return;
    }
    usernameToStore = rawUsername;
  } else if (emailToStore === null) {
    usernameToStore = generateUniqueUsername(fullName);
  }

  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    res.status(422).json({ error: 'La contraseña debe tener al menos 8 caracteres, letras y números.' });
    return;
  }
  if (!['active', 'pending', 'suspended'].includes(status)) {
    res.status(422).json({ error: 'Estado de cuenta inválido.' });
    return;
  }

  const targetRole = db.prepare('SELECT id, name, slug FROM roles WHERE id = ?').get(roleId) as
    | { id: number; name: string; slug: string }
    | undefined;
  if (!targetRole) {
    res.status(422).json({ error: 'Rol seleccionado no existe.' });
    return;
  }

  if (targetRole.slug === 'administrador' && !req.user!.permissions.includes('roles.manage')) {
    res.status(403).json({ error: 'Solo un administrador puede crear otros administradores.' });
    return;
  }

  let sidebarSectionsJsonToStore: string | null = null;
  if (
    Array.isArray(req.body?.sidebarSections) &&
    req.user!.permissions.includes('roles.manage')
  ) {
    const requestedSections = Array.from(
      new Set(
        req.body.sidebarSections
          .map((s: unknown) => String(s))
          .filter((s: string): s is SidebarSectionId => isSidebarSectionId(s))
      )
    ) as SidebarSectionId[];
    const rolePerms = getRolePermissionCodes(roleId);
    const disallowed = requestedSections.filter(
      (sec) => !isSidebarSectionPermitted(sec, targetRole.slug, rolePerms)
    );
    if (disallowed.length > 0) {
      res.status(422).json({
        error: `El rol ${targetRole.name} no tiene permisos para: ${disallowed.join(', ')}.`,
      });
      return;
    }
    const ordered = ALL_SIDEBAR_SECTION_IDS.filter((id) => requestedSections.includes(id));
    if (targetRole.slug === 'administrador') {
      if (!ordered.includes('overview')) ordered.unshift('overview');
      if (!ordered.includes('permissions')) ordered.push('permissions');
    }
    sidebarSectionsJsonToStore = JSON.stringify(ordered);
  }

  const info = db
    .prepare(
      'INSERT INTO users (full_name, username, email, password_hash, role_id, status, sidebar_sections_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      fullName,
      usernameToStore,
      emailToStore,
      hashPassword(password),
      roleId,
      status,
      sidebarSectionsJsonToStore
    );

  const newId = Number(info.lastInsertRowid);
  const createdLabel = emailToStore ?? `@${usernameToStore}`;
  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'user.create',
    `users/${newId}`,
    `${createdLabel} (${targetRole.name})${emailToStore === null ? ' [sin correo]' : ''}`
  );

  res.status(201).json({ id: newId, username: usernameToStore, email: emailToStore });
});

app.patch(
  '/api/users/:id',
  requireAuth,
  requirePermission('users.edit'),
  requireSection('users'),
  (req: AuthedRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'ID de usuario inválido.' });
    return;
  }

  const target = db
    .prepare(
      `SELECT u.id, u.full_name, u.username, u.email, u.role_id, u.status, r.slug AS role_slug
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
        status: string;
        role_slug: string;
      }
    | undefined;

  if (!target) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const fullName = req.body?.fullName !== undefined ? String(req.body.fullName).trim() : undefined;
  const roleId = req.body?.roleId !== undefined ? Number(req.body.roleId) : target.role_id;
  const status = req.body?.status !== undefined ? String(req.body.status) : target.status;

  if (fullName !== undefined && (fullName.length < 2 || fullName.length > 80)) {
    res.status(422).json({ error: 'El nombre debe tener entre 2 y 80 caracteres.' });
    return;
  }
  if (!['active', 'pending', 'suspended'].includes(status)) {
    res.status(422).json({ error: 'Estado inválido.' });
    return;
  }

  const nextRole = db.prepare('SELECT id, name, slug FROM roles WHERE id = ?').get(roleId) as
    | { id: number; name: string; slug: string }
    | undefined;
  if (!nextRole) {
    res.status(422).json({ error: 'Rol inválido.' });
    return;
  }

  if (target.status === 'pending' && status !== 'pending' && req.user!.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el administrador puede aprobar o resolver solicitudes de registro pendientes.',
    });
    return;
  }

  if (
    (target.role_slug === 'administrador' || nextRole.slug === 'administrador') &&
    !req.user!.permissions.includes('roles.manage')
  ) {
    res.status(403).json({ error: 'No tienes permiso para modificar cuentas de administrador.' });
    return;
  }

  const wasActiveAdmin = target.role_slug === 'administrador' && target.status === 'active';
  const willStayActiveAdmin = nextRole.slug === 'administrador' && status === 'active';
  if (wasActiveAdmin && !willStayActiveAdmin && countActiveAdmins() <= 1) {
    res.status(409).json({ error: 'No puedes suspender o degradar al último administrador activo.' });
    return;
  }

  db.prepare(
    'UPDATE users SET full_name = COALESCE(?, full_name), role_id = ?, status = ? WHERE id = ?'
  ).run(fullName ?? null, roleId, status, userId);

  if (status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'user.update',
    `users/${userId}`,
    `${getUserDisplayIdentifier(target)} -> rol:${nextRole.name}, estado:${status}`
  );

  res.json({ ok: true });
});

app.put(
  '/api/users/:id/sidebar-sections',
  requireAuth,
  requirePermission('roles.manage'),
  requireAnySection(['users', 'permissions']),
  (req: AuthedRequest, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de usuario inválido.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.role_id,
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
          role_name: string;
          role_slug: string;
          role_sidebar_sections_json: string | null;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }

    const rolePerms = getRolePermissionCodes(target.role_id);
    const roleConfigured = parseSidebarSectionsJson(target.role_sidebar_sections_json);
    const rawSections = req.body?.sidebarSections;

    let userConfigured: SidebarSectionId[] | null = null;
    if (rawSections !== null && rawSections !== undefined) {
      if (!Array.isArray(rawSections)) {
        res.status(422).json({ error: 'Formato inválido para apartados de la barra lateral.' });
        return;
      }

      const uniqueValid = Array.from(
        new Set(
          rawSections
            .map((s: unknown) => String(s))
            .filter((s: string): s is SidebarSectionId => isSidebarSectionId(s))
        )
      ) as SidebarSectionId[];

      const disallowed = uniqueValid.filter(
        (sec) => !isSidebarSectionPermitted(sec, target.role_slug, rolePerms)
      );
      if (disallowed.length > 0) {
        res.status(422).json({
          error: `El rol ${target.role_name} del usuario no tiene los permisos requeridos para: ${disallowed.join(', ')}.`,
        });
        return;
      }

      if (target.role_slug === 'administrador') {
        if (!uniqueValid.includes('overview') || !uniqueValid.includes('permissions')) {
          res.status(409).json({
            error: 'Las cuentas Administrador deben conservar acceso a Resumen y Permisos y Roles.',
          });
          return;
        }
      }

      userConfigured = ALL_SIDEBAR_SECTION_IDS.filter((id) => uniqueValid.includes(id));
    }

    db.prepare('UPDATE users SET sidebar_sections_json = ? WHERE id = ?').run(
      userConfigured === null ? null : JSON.stringify(userConfigured),
      userId
    );

    const effectiveSidebarSections = computeEffectiveSidebarSections(
      target.role_slug,
      rolePerms,
      roleConfigured,
      userConfigured
    );

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'user.sidebar_sections',
      `users/${userId}`,
      userConfigured === null
        ? `${getUserDisplayIdentifier(target)}: hereda apartados del rol ${target.role_name}`
        : `${getUserDisplayIdentifier(target)}: ${effectiveSidebarSections.length} apartado(s) personalizado(s)`
    );

    res.json({
      ok: true,
      sidebarSections: userConfigured,
      effectiveSidebarSections,
    });
  }
);

app.delete(
  '/api/users/:id',
  requireAuth,
  requirePermission('users.delete'),
  requireSection('users'),
  (req: AuthedRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'ID inválido.' });
    return;
  }
  if (userId === req.user!.id) {
    res.status(409).json({ error: 'No puedes eliminar tu propia cuenta en sesión.' });
    return;
  }

  const target = db
    .prepare(
      `SELECT u.id, u.full_name, u.username, u.email, u.status, r.slug AS role_slug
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
        status: string;
        role_slug: string;
      }
    | undefined;

  if (!target) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  if (target.role_slug === 'administrador' && target.status === 'active' && countActiveAdmins() <= 1) {
    res.status(409).json({ error: 'No se puede eliminar al último administrador activo.' });
    return;
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'user.delete',
    `users/${userId}`,
    getUserDisplayIdentifier(target)
  );

  res.json({ ok: true });
});

app.get(
  '/api/users/password-reset-requests',
  requireAuth,
  requirePermission('users.edit'),
  (req: AuthedRequest, res) => {
    const canManageRoles = req.user!.permissions.includes('roles.manage') && !req.realAdmin;
    const rows = db
      .prepare(
        `SELECT prr.id, prr.user_id, prr.identifier_submitted, prr.note, prr.created_at,
                u.full_name, u.username, u.email, r.name AS role_name, r.slug AS role_slug
         FROM password_reset_requests prr
         INNER JOIN users u ON u.id = prr.user_id
         INNER JOIN roles r ON r.id = u.role_id
         WHERE prr.status = 'pending' AND u.status = 'active'
         ORDER BY prr.id DESC`
      )
      .all() as {
      id: number;
      user_id: number;
      identifier_submitted: string;
      note: string;
      created_at: string;
      full_name: string;
      username: string | null;
      email: string | null;
      role_name: string;
      role_slug: string;
    }[];

    const filtered = canManageRoles
      ? rows
      : rows.filter((item) => item.role_slug !== 'administrador');

    res.json({ requests: filtered });
  }
);

app.delete(
  '/api/users/password-reset-requests/:requestId',
  requireAuth,
  requirePermission('users.edit'),
  (req: AuthedRequest, res) => {
    const requestId = Number(req.params.requestId);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      res.status(400).json({ error: 'ID de solicitud inválido.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT prr.id, prr.user_id, r.slug AS role_slug, u.full_name, u.username, u.email
         FROM password_reset_requests prr
         INNER JOIN users u ON u.id = prr.user_id
         INNER JOIN roles r ON r.id = u.role_id
         WHERE prr.id = ? LIMIT 1`
      )
      .get(requestId) as
      | {
          id: number;
          user_id: number;
          role_slug: string;
          full_name: string;
          username: string | null;
          email: string | null;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Solicitud no encontrada.' });
      return;
    }

    if (
      row.role_slug === 'administrador' &&
      (!req.user!.permissions.includes('roles.manage') || req.realAdmin)
    ) {
      res.status(403).json({ error: 'No tienes permiso para gestionar solicitudes de administradores.' });
      return;
    }

    db.prepare(
      `UPDATE password_reset_requests
       SET status = 'dismissed', resolved_by = ?, resolved_at = ?
       WHERE id = ?`
    ).run(req.user!.id, new Date().toISOString(), requestId);

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'user.password_reset_request.dismiss',
      `users/${row.user_id}`,
      `Solicitud #${requestId} descartada (${getUserDisplayIdentifier(row)})`
    );

    res.json({ ok: true });
  }
);

app.post(
  '/api/users/:id/reset-password-link',
  requireAuth,
  requirePermission('users.edit'),
  (req: AuthedRequest, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de usuario inválido.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.status, r.slug AS role_slug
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
          status: string;
          role_slug: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }

    if (
      target.role_slug === 'administrador' &&
      (!req.user!.permissions.includes('roles.manage') || req.realAdmin)
    ) {
      res.status(403).json({
        error: 'No tienes permiso para restablecer contraseñas de administradores.',
      });
      return;
    }

    if (target.role_slug === 'administrador' && getEnvAdminPasscode().length > 0) {
      res.status(409).json({
        error: 'La contraseña de administrador está gestionada por ADMIN_PASSCODE en el servidor.',
      });
      return;
    }

    if (target.status !== 'active') {
      res.status(422).json({
        error: 'Solo puedes generar enlaces de recuperación para usuarios con estado activo.',
      });
      return;
    }

    const rawHours = Number(req.body?.expiresInHours ?? 24);
    const expiresInHours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.trunc(rawHours))) : 24;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000).toISOString();
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenPreview = `${rawToken.slice(0, 6)}...${rawToken.slice(-4)}`;

    db.prepare(
      `UPDATE password_reset_tokens
       SET revoked_at = ?
       WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL`
    ).run(nowIso, target.id);

    db.prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, token_preview, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(target.id, hashToken(rawToken), tokenPreview, req.user!.id, expiresAt);

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'user.password_reset_link.create',
      `users/${target.id}`,
      `Enlace para ${getUserDisplayIdentifier(target)} (expira en ${expiresInHours}h)`
    );

    res.status(201).json({
      rawToken,
      expiresAt,
      user: {
        id: target.id,
        fullName: target.full_name,
        email: target.email,
        username: target.username,
      },
    });
  }
);

app.post(
  '/api/users/:id/password',
  requireAuth,
  requirePermission('users.edit'),
  (req: AuthedRequest, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de usuario inválido.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.status, r.slug AS role_slug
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
          status: string;
          role_slug: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }

    if (
      target.role_slug === 'administrador' &&
      (!req.user!.permissions.includes('roles.manage') || req.realAdmin)
    ) {
      res.status(403).json({
        error: 'No tienes permiso para cambiar la contraseña de cuentas de administrador.',
      });
      return;
    }

    if (target.role_slug === 'administrador' && getEnvAdminPasscode().length > 0) {
      res.status(409).json({
        error: 'La contraseña de administrador está gestionada por ADMIN_PASSCODE en el servidor.',
      });
      return;
    }

    const newPassword = String(req.body?.newPassword ?? '');
    const pwdError = validatePasswordStrength(newPassword);
    if (pwdError) {
      res.status(422).json({ error: pwdError });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(newPassword),
      target.id
    );

    db.prepare(
      `UPDATE password_reset_tokens
       SET revoked_at = ?
       WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL`
    ).run(nowIso, target.id);

    db.prepare(
      `UPDATE password_reset_requests
       SET status = 'resolved', resolved_by = ?, resolved_at = ?
       WHERE user_id = ? AND status = 'pending'`
    ).run(req.user!.id, nowIso, target.id);

    if (target.id === req.user!.id && req.rawToken) {
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
        target.id,
        hashToken(req.rawToken)
      );
    } else {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    }

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'user.password_reset_admin',
      `users/${target.id}`,
      `Contraseña restablecida para ${getUserDisplayIdentifier(target)}`
    );

    res.json({ ok: true });
  }
);

// ==================== ADMIN REGISTRATION REQUESTS ====================

app.get(
  '/api/admin/registration-requests',
  requireAuth,
  requireAdminRole,
  requireSection('registrations'),
  (_req: AuthedRequest, res) => {
    const requests = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.role_id, u.status, u.created_at,
                r.name AS role_name, r.slug AS role_slug
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         WHERE u.status = 'pending'
         ORDER BY u.id DESC`
      )
      .all();

    const roles = db.prepare('SELECT id, name, slug FROM roles ORDER BY id ASC').all();

    const recentDecisions = db
      .prepare(
        `SELECT id, user_id, user_email, action, target, details, created_at
         FROM audit_logs
         WHERE action IN ('user.register', 'registration.approve', 'registration.reject')
         ORDER BY id DESC
         LIMIT 20`
      )
      .all();

    res.json({
      requests,
      roles,
      registrationMode: getSetting('registration_mode', 'open'),
      defaultRegisterRoleSlug: getSetting('default_register_role_slug', 'visor'),
      recentDecisions,
    });
  }
);

app.post(
  '/api/admin/registration-requests/:id/approve',
  requireAuth,
  requireAdminRole,
  requireSection('registrations'),
  (req: AuthedRequest, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de solicitud inválido.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.role_id, u.status
         FROM users u
         WHERE u.id = ? LIMIT 1`
      )
      .get(userId) as
      | {
          id: number;
          full_name: string;
          username: string | null;
          email: string | null;
          role_id: number;
          status: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Solicitud de registro no encontrada.' });
      return;
    }

    if (target.status !== 'pending') {
      res.status(409).json({ error: 'Esta cuenta ya no se encuentra pendiente de aprobación.' });
      return;
    }

    const requestedRoleId =
      req.body?.roleId !== undefined ? Number(req.body.roleId) : target.role_id;
    const role = db.prepare('SELECT id, name, slug FROM roles WHERE id = ?').get(requestedRoleId) as
      | { id: number; name: string; slug: string }
      | undefined;

    if (!role) {
      res.status(422).json({ error: 'El rol seleccionado no existe.' });
      return;
    }

    db.prepare("UPDATE users SET status = 'active', role_id = ? WHERE id = ?").run(role.id, userId);

    const targetLabel = getUserDisplayIdentifier(target);
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'registration.approve',
      `users/${userId}`,
      `Solicitud aprobada para ${targetLabel} (${target.full_name}) con rol ${role.name}`
    );

    res.json({
      ok: true,
      pendingCount: countPendingRegistrations(),
    });
  }
);

app.post(
  '/api/admin/registration-requests/:id/reject',
  requireAuth,
  requireAdminRole,
  requireSection('registrations'),
  (req: AuthedRequest, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de solicitud inválido.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.full_name, u.username, u.email, u.status
         FROM users u
         WHERE u.id = ? LIMIT 1`
      )
      .get(userId) as
      | {
          id: number;
          full_name: string;
          username: string | null;
          email: string | null;
          status: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Solicitud de registro no encontrada.' });
      return;
    }

    if (target.status !== 'pending') {
      res.status(409).json({ error: 'Solo se pueden rechazar solicitudes en estado pendiente.' });
      return;
    }

    const reason = String(req.body?.reason ?? '')
      .trim()
      .slice(0, 200);

    db.prepare("DELETE FROM users WHERE id = ? AND status = 'pending'").run(userId);

    const targetLabel = getUserDisplayIdentifier(target);
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'registration.reject',
      `users/${userId}`,
      `Solicitud rechazada para ${targetLabel} (${target.full_name})${
        reason ? ` · Motivo: ${reason}` : ''
      }`
    );

    res.json({
      ok: true,
      pendingCount: countPendingRegistrations(),
    });
  }
);

// ==================== SHARE & INVITE LINKS ====================

app.get(
  '/api/share-links',
  requireAuth,
  requireAnyPermission(['users.view', 'users.create']),
  (_req, res) => {
    const rows = db
      .prepare(
        `SELECT sl.id, sl.token_preview, sl.label, sl.link_type, sl.role_id,
                r.name AS role_name, r.slug AS role_slug,
                sl.auto_activate, sl.max_uses, sl.uses_count,
                sl.expires_at, sl.revoked_at, sl.created_by,
                u.full_name AS creator_name, sl.created_at
         FROM share_links sl
         LEFT JOIN roles r ON r.id = sl.role_id
         LEFT JOIN users u ON u.id = sl.created_by
         ORDER BY sl.id DESC
         LIMIT 50`
      )
      .all() as {
      id: number;
      token_preview: string;
      label: string;
      link_type: 'invite' | 'access';
      role_id: number | null;
      role_name: string | null;
      role_slug: string | null;
      auto_activate: number;
      max_uses: number | null;
      uses_count: number;
      expires_at: string | null;
      revoked_at: string | null;
      created_by: number;
      creator_name: string | null;
      created_at: string;
    }[];

    const nowMs = Date.now();
    const links = rows.map((row) => {
      let computedStatus: 'active' | 'revoked' | 'expired' | 'exhausted' = 'active';
      if (row.revoked_at) {
        computedStatus = 'revoked';
      } else if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs) {
        computedStatus = 'expired';
      } else if (row.max_uses !== null && row.uses_count >= row.max_uses) {
        computedStatus = 'exhausted';
      }
      return {
        ...row,
        auto_activate: Boolean(row.auto_activate),
        status: computedStatus,
      };
    });

    res.json({ links });
  }
);

app.post(
  '/api/share-links',
  requireAuth,
  requirePermission('users.create'),
  (req: AuthedRequest, res) => {
    const label = String(req.body?.label ?? '')
      .trim()
      .slice(0, 80);
    const linkType = req.body?.linkType === 'access' ? 'access' : 'invite';
    const roleId = Number(req.body?.roleId ?? 0);
    const autoActivate = req.body?.autoActivate !== false;

    const rawMaxUses = req.body?.maxUses;
    let maxUses: number | null = null;
    if (rawMaxUses !== null && rawMaxUses !== undefined && rawMaxUses !== '') {
      const parsed = Number(rawMaxUses);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
        res.status(422).json({ error: 'El límite de usos debe estar entre 1 y 1000.' });
        return;
      }
      maxUses = parsed;
    }

    const rawHours = req.body?.expiresInHours;
    let expiresAt: string | null = null;
    if (rawHours !== null && rawHours !== undefined && rawHours !== '') {
      const hours = Number(rawHours);
      if (!Number.isFinite(hours) || hours < 1 || hours > 8760) {
        res.status(422).json({ error: 'La caducidad debe estar entre 1 hora y 365 días.' });
        return;
      }
      expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    }

    let targetRole: { id: number; name: string; slug: string } | null = null;
    if (linkType === 'invite') {
      targetRole =
        (db.prepare('SELECT id, name, slug FROM roles WHERE id = ? LIMIT 1').get(roleId) as
          | { id: number; name: string; slug: string }
          | undefined) ?? null;
      if (!targetRole) {
        res.status(422).json({ error: 'El rol seleccionado para el enlace no existe.' });
        return;
      }
      if (
        targetRole.slug === 'administrador' &&
        !req.user!.permissions.includes('roles.manage')
      ) {
        res.status(403).json({
          error: 'Solo un administrador puede generar enlaces con rol de Administrador.',
        });
        return;
      }
    }

    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const tokenPreview = `${rawToken.slice(0, 6)}...${rawToken.slice(-4)}`;

    const info = db
      .prepare(
        `INSERT INTO share_links
         (token_hash, token_preview, label, link_type, role_id, auto_activate, max_uses, expires_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tokenHash,
        tokenPreview,
        label,
        linkType,
        targetRole ? targetRole.id : null,
        autoActivate ? 1 : 0,
        maxUses,
        expiresAt,
        req.user!.id
      );

    const linkId = Number(info.lastInsertRowid);
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'share_link.create',
      `share_links/${linkId}`,
      `${linkType}${targetRole ? ` · rol ${targetRole.name}` : ''}${label ? ` · ${label}` : ''}`
    );

    const createdRow = db
      .prepare(
        `SELECT sl.id, sl.token_preview, sl.label, sl.link_type, sl.role_id,
                r.name AS role_name, r.slug AS role_slug,
                sl.auto_activate, sl.max_uses, sl.uses_count,
                sl.expires_at, sl.revoked_at, sl.created_by,
                u.full_name AS creator_name, sl.created_at
         FROM share_links sl
         LEFT JOIN roles r ON r.id = sl.role_id
         LEFT JOIN users u ON u.id = sl.created_by
         WHERE sl.id = ? LIMIT 1`
      )
      .get(linkId) as Record<string, unknown>;

    res.status(201).json({
      rawToken,
      link: {
        ...createdRow,
        auto_activate: Boolean(createdRow.auto_activate),
        status: 'active',
      },
    });
  }
);

app.patch(
  '/api/share-links/:id/revoke',
  requireAuth,
  requirePermission('users.create'),
  (req: AuthedRequest, res) => {
    const linkId = Number(req.params.id);
    const existing = db
      .prepare('SELECT id, label, revoked_at FROM share_links WHERE id = ? LIMIT 1')
      .get(linkId) as { id: number; label: string; revoked_at: string | null } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Enlace compartido no encontrado.' });
      return;
    }

    if (!existing.revoked_at) {
      db.prepare("UPDATE share_links SET revoked_at = datetime('now') WHERE id = ?").run(linkId);
      logAudit(
        req.user!.id,
        getUserDisplayIdentifier(req.user!),
        'share_link.revoke',
        `share_links/${linkId}`,
        existing.label || 'Enlace revocado'
      );
    }

    res.json({ ok: true });
  }
);

app.delete(
  '/api/share-links/:id',
  requireAuth,
  requirePermission('users.create'),
  (req: AuthedRequest, res) => {
    const linkId = Number(req.params.id);
    const existing = db
      .prepare('SELECT id, label FROM share_links WHERE id = ? LIMIT 1')
      .get(linkId) as { id: number; label: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Enlace compartido no encontrado.' });
      return;
    }

    db.prepare('DELETE FROM share_links WHERE id = ?').run(linkId);
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'share_link.delete',
      `share_links/${linkId}`,
      existing.label || 'Enlace eliminado'
    );

    res.json({ ok: true });
  }
);

// ==================== ROLES & PERMISSIONS ====================

app.get(
  '/api/roles',
  requireAuth,
  requireAnyPermission(['roles.manage', 'users.view', 'users.create']),
  (_req, res) => {
    const rawRoles = db
      .prepare(
        `SELECT r.id, r.name, r.slug, r.description, r.is_system, r.sidebar_sections_json, r.created_at,
                (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count
         FROM roles r
         ORDER BY r.id ASC`
      )
      .all() as {
      id: number;
      name: string;
      slug: string;
      description: string;
      is_system: number;
      sidebar_sections_json: string | null;
      created_at: string;
      user_count: number;
    }[];

    const permissions = db
      .prepare('SELECT id, code, name, category, description FROM permissions ORDER BY id ASC')
      .all() as { id: number; code: string; name: string; category: string; description: string }[];

    const mappings = db.prepare('SELECT role_id, permission_id FROM role_permissions').all() as {
      role_id: number;
      permission_id: number;
    }[];

    const permCodeById = new Map(permissions.map((p) => [p.id, p.code]));
    const roles = rawRoles.map((r) => {
      const rolePermCodes = mappings
        .filter((m) => m.role_id === r.id)
        .map((m) => permCodeById.get(m.permission_id))
        .filter((code): code is string => Boolean(code));
      const roleConfigured = parseSidebarSectionsJson(r.sidebar_sections_json);
      return {
        id: r.id,
        name: r.name,
        slug: r.slug,
        description: r.description,
        is_system: r.is_system,
        created_at: r.created_at,
        user_count: r.user_count,
        sidebarSections: roleConfigured,
        effectiveSidebarSections: computeEffectiveSidebarSections(
          r.slug,
          rolePermCodes,
          roleConfigured,
          null
        ),
      };
    });

    res.json({
      roles,
      permissions,
      mappings,
      settings: {
        registrationMode: getSetting('registration_mode', 'open'),
        defaultRegisterRoleSlug: getSetting('default_register_role_slug', 'visor'),
      },
    });
  }
);

app.post('/api/roles', requireAuth, requirePermission('roles.manage'), (req: AuthedRequest, res) => {
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const permissionIds: number[] = Array.isArray(req.body?.permissionIds)
    ? Array.from(
        new Set(
          req.body.permissionIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
        )
      )
    : [];

  if (name.length < 2 || name.length > 50) {
    res.status(422).json({ error: 'El nombre del rol debe tener entre 2 y 50 caracteres.' });
    return;
  }

  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  if (!slug) {
    res.status(422).json({ error: 'Nombre de rol inválido.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM roles WHERE slug = ? LIMIT 1').get(slug);
  if (existing) {
    res.status(409).json({ error: 'Ya existe un rol con un identificador similar.' });
    return;
  }

  let sidebarSectionsJson: string | null = null;
  if (Array.isArray(req.body?.sidebarSections)) {
    const selectedPerms = db
      .prepare('SELECT id, code FROM permissions')
      .all() as { id: number; code: string }[];
    const permCodes = selectedPerms
      .filter((p) => permissionIds.includes(p.id))
      .map((p) => p.code);
    const requested = Array.from(
      new Set(
        req.body.sidebarSections
          .map((s: unknown) => String(s))
          .filter((s: string): s is SidebarSectionId => isSidebarSectionId(s))
      )
    ) as SidebarSectionId[];
    const valid = ALL_SIDEBAR_SECTION_IDS.filter(
      (id) => requested.includes(id) && isSidebarSectionPermitted(id, slug, permCodes)
    );
    sidebarSectionsJson = JSON.stringify(valid);
  }

  const info = db
    .prepare(
      'INSERT INTO roles (name, slug, description, is_system, sidebar_sections_json) VALUES (?, ?, ?, 0, ?)'
    )
    .run(name, slug, description, sidebarSectionsJson);
  const roleId = Number(info.lastInsertRowid);

  const insertPerm = db.prepare(
    'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)'
  );
  for (const pid of permissionIds) {
    insertPerm.run(roleId, pid);
  }

  logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'role.create', `roles/${roleId}`, name);
  res.status(201).json({ id: roleId, slug });
});

app.put(
  '/api/roles/:id/permissions',
  requireAuth,
  requirePermission('roles.manage'),
  (req: AuthedRequest, res) => {
    const roleId = Number(req.params.id);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      res.status(400).json({ error: 'ID de rol inválido.' });
      return;
    }

    const role = db
      .prepare('SELECT id, name, slug, sidebar_sections_json FROM roles WHERE id = ?')
      .get(roleId) as
      | { id: number; name: string; slug: string; sidebar_sections_json: string | null }
      | undefined;
    if (!role) {
      res.status(404).json({ error: 'Rol no encontrado.' });
      return;
    }

    const permissionIds: number[] = Array.isArray(req.body?.permissionIds)
      ? Array.from(
          new Set(
            req.body.permissionIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
          )
        )
      : [];

    if (role.slug === 'administrador') {
      const rolesManage = db
        .prepare("SELECT id FROM permissions WHERE code = 'roles.manage' LIMIT 1")
        .get() as { id: number } | undefined;
      if (rolesManage && !permissionIds.includes(rolesManage.id)) {
        res.status(409).json({
          error: 'El rol Administrador debe conservar el permiso de administrar permisos.',
        });
        return;
      }
    }

    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
      const stmt = db.prepare(
        'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)'
      );
      for (const pid of permissionIds) {
        stmt.run(roleId, pid);
      }

      const existingSidebar = parseSidebarSectionsJson(role.sidebar_sections_json);
      if (existingSidebar !== null) {
        const updatedPerms = getRolePermissionCodes(roleId);
        const pruned = existingSidebar.filter((sec) =>
          isSidebarSectionPermitted(sec, role.slug, updatedPerms)
        );
        db.prepare('UPDATE roles SET sidebar_sections_json = ? WHERE id = ?').run(
          JSON.stringify(pruned),
          roleId
        );
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'role.permissions',
      `roles/${roleId}`,
      `${role.name}: ${permissionIds.length} permisos asignados`
    );

    res.json({ ok: true });
  }
);

app.put(
  '/api/roles/:id/sidebar-sections',
  requireAuth,
  requirePermission('roles.manage'),
  (req: AuthedRequest, res) => {
    const roleId = Number(req.params.id);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      res.status(400).json({ error: 'ID de rol inválido.' });
      return;
    }

    const role = db.prepare('SELECT id, name, slug FROM roles WHERE id = ?').get(roleId) as
      | { id: number; name: string; slug: string }
      | undefined;
    if (!role) {
      res.status(404).json({ error: 'Rol no encontrado.' });
      return;
    }

    const rolePerms = getRolePermissionCodes(roleId);
    const rawSections = req.body?.sidebarSections;

    let configured: SidebarSectionId[] | null = null;
    if (rawSections !== null && rawSections !== undefined) {
      if (!Array.isArray(rawSections)) {
        res.status(422).json({ error: 'Formato inválido para apartados de la barra lateral.' });
        return;
      }

      const uniqueValid = Array.from(
        new Set(
          rawSections
            .map((s: unknown) => String(s))
            .filter((s: string): s is SidebarSectionId => isSidebarSectionId(s))
        )
      ) as SidebarSectionId[];

      const disallowed = uniqueValid.filter(
        (sec) => !isSidebarSectionPermitted(sec, role.slug, rolePerms)
      );
      if (disallowed.length > 0) {
        res.status(422).json({
          error: `El rol ${role.name} no posee los permisos necesarios para: ${disallowed.join(', ')}.`,
        });
        return;
      }

      if (role.slug === 'administrador') {
        if (!uniqueValid.includes('overview') || !uniqueValid.includes('permissions')) {
          res.status(409).json({
            error: 'El rol Administrador debe conservar acceso a Resumen y Permisos y Roles.',
          });
          return;
        }
      }

      configured = ALL_SIDEBAR_SECTION_IDS.filter((id) => uniqueValid.includes(id));
    }

    db.prepare('UPDATE roles SET sidebar_sections_json = ? WHERE id = ?').run(
      configured === null ? null : JSON.stringify(configured),
      roleId
    );

    const effectiveSidebarSections = computeEffectiveSidebarSections(
      role.slug,
      rolePerms,
      configured,
      null
    );

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'role.sidebar_sections',
      `roles/${roleId}`,
      configured === null
        ? `${role.name}: acceso automático según permisos`
        : `${role.name}: ${effectiveSidebarSections.length} apartado(s) habilitado(s)`
    );

    res.json({
      ok: true,
      sidebarSections: configured,
      effectiveSidebarSections,
    });
  }
);

app.get('/api/sidebar-titles', requireAuth, (_req: AuthedRequest, res) => {
  res.json({ sidebarTitles: getSidebarCustomTitles() });
});

app.put('/api/sidebar-titles', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const canEdit =
    user.permissions.includes('roles.manage') ||
    user.roleSlug === 'administrador' ||
    user.roleSlug === 'admin';
  if (!canEdit) {
    res.status(403).json({
      error: 'No tienes permiso para editar los nombres de las secciones de la barra lateral.',
    });
    return;
  }

  const rawTitles = req.body?.titles;
  if (!rawTitles || typeof rawTitles !== 'object' || Array.isArray(rawTitles)) {
    res.status(422).json({ error: 'Formato inválido para los títulos de la barra lateral.' });
    return;
  }

  const saved = saveSidebarCustomTitles(rawTitles);
  const changedCount = Object.keys(saved).length;

  logAudit(
    user.id,
    getUserDisplayIdentifier(user),
    'sidebar.titles.update',
    'system_settings',
    changedCount > 0
      ? `${changedCount} título(s) personalizado(s) en barra lateral`
      : 'Títulos de barra lateral restablecidos a predeterminados'
  );

  res.json({ ok: true, sidebarTitles: saved });
});

app.delete('/api/roles/:id', requireAuth, requirePermission('roles.manage'), (req: AuthedRequest, res) => {
  const roleId = Number(req.params.id);
  const role = db.prepare('SELECT id, name, is_system FROM roles WHERE id = ?').get(roleId) as
    | { id: number; name: string; is_system: number }
    | undefined;

  if (!role) {
    res.status(404).json({ error: 'Rol no encontrado.' });
    return;
  }
  if (role.is_system === 1) {
    res.status(409).json({ error: 'Los roles base del sistema no pueden eliminarse.' });
    return;
  }

  const assigned = db.prepare('SELECT COUNT(*) AS c FROM users WHERE role_id = ?').get(roleId) as {
    c: number;
  };
  if (assigned.c > 0) {
    res.status(409).json({
      error: 'Reasigna los usuarios de este rol antes de eliminarlo.',
    });
    return;
  }

  db.prepare('DELETE FROM roles WHERE id = ?').run(roleId);
  logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'role.delete', `roles/${roleId}`, role.name);
  res.json({ ok: true });
});

app.patch('/api/settings', requireAuth, requirePermission('roles.manage'), (req: AuthedRequest, res) => {
  const registrationMode = String(req.body?.registrationMode ?? '');
  const defaultRegisterRoleSlug = String(req.body?.defaultRegisterRoleSlug ?? '');

  if (registrationMode && !['open', 'approval', 'closed'].includes(registrationMode)) {
    res.status(422).json({ error: 'Modo de registro inválido.' });
    return;
  }

  if (defaultRegisterRoleSlug) {
    if (defaultRegisterRoleSlug === 'administrador') {
      res.status(422).json({
        error: 'El rol por defecto para registro público no puede ser Administrador.',
      });
      return;
    }
    const roleExists = db
      .prepare('SELECT id FROM roles WHERE slug = ? LIMIT 1')
      .get(defaultRegisterRoleSlug);
    if (!roleExists) {
      res.status(422).json({ error: 'El rol predeterminado seleccionado no existe.' });
      return;
    }
    setSetting('default_register_role_slug', defaultRegisterRoleSlug);
  }

  if (registrationMode) {
    setSetting('registration_mode', registrationMode);
  }

  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'settings.update',
    'system_settings',
    `registro=${getSetting('registration_mode')}, rol_defecto=${getSetting('default_register_role_slug')}`
  );

  res.json({
    registrationMode: getSetting('registration_mode'),
    defaultRegisterRoleSlug: getSetting('default_register_role_slug'),
  });
});

// ==================== DATABASE EXPLORER & CRUD ====================

app.get(
  '/api/db/tables',
  requireAuth,
  requirePermission('db.read'),
  requireAnySection(['dashboard', 'database', 'reports']),
  (_req, res) => {
    res.json({ tables: getApplicationTables() });
  }
);

app.post(
  '/api/db/tables',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
  const tableName = String(req.body?.tableName ?? '').trim();
  const columns = Array.isArray(req.body?.columns) ? req.body.columns : [];
  const initialRows = Array.isArray(req.body?.initialRows) ? req.body.initialRows : [];

  if (!isValidIdentifier(tableName) || INTERNAL_TABLES.has(tableName.toLowerCase())) {
    res.status(422).json({
      error: 'Nombre de tabla inválido o reservado (usa solo letras, números y guion bajo).',
    });
    return;
  }

  const existing = getApplicationTables().some((t) => t.name.toLowerCase() === tableName.toLowerCase());
  if (existing) {
    res.status(409).json({ error: 'Ya existe una tabla con ese nombre.' });
    return;
  }

  if (columns.length === 0 || columns.length > 60) {
    res.status(422).json({ error: 'Define entre 1 y 60 columnas para la nueva tabla.' });
    return;
  }

  const colDefs: string[] = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT'];
  const seenCols = new Set<string>(['id']);
  const validColNames: string[] = [];

  for (const col of columns) {
    const colName = String(col?.name ?? '').trim();
    const colType = String(col?.type ?? 'TEXT').toUpperCase();
    const required = Boolean(col?.required);
    const unique = Boolean(col?.unique);

    if (!isValidIdentifier(colName) || seenCols.has(colName.toLowerCase())) {
      res.status(422).json({ error: `Nombre de columna inválido o duplicado: ${colName}` });
      return;
    }
    if (!ALLOWED_COLUMN_TYPES.has(colType)) {
      res.status(422).json({ error: `Tipo de dato no soportado: ${colType}` });
      return;
    }
    seenCols.add(colName.toLowerCase());
    validColNames.push(colName);
    const sqlType = colType === 'BOOLEAN' ? 'INTEGER' : colType === 'DATETIME' ? 'TEXT' : colType;
    colDefs.push(
      `${quoteIdent(colName)} ${sqlType}${required ? ' NOT NULL' : ''}${unique ? ' UNIQUE' : ''}`
    );
  }

  if (initialRows.length > 0 && !req.user!.permissions.includes('db.write')) {
    res.status(403).json({ error: 'Necesitas el permiso db.write para insertar filas iniciales.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.exec(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs.join(', ')})`);

    let insertedCount = 0;
    if (initialRows.length > 0) {
      const safeCols = validColNames.map(quoteIdent).join(', ');
      const placeholders = validColNames.map(() => '?').join(', ');
      const stmt = db.prepare(
        `INSERT INTO ${quoteIdent(tableName)} (${safeCols}) VALUES (${placeholders})`
      );
      for (const row of initialRows.slice(0, 2000)) {
        if (!row || typeof row !== 'object') continue;
        const vals = validColNames.map((c) => {
          const v = (row as Record<string, unknown>)[c];
          return v === undefined || v === '' ? null : (v as string | number | null);
        });
        stmt.run(...vals);
        insertedCount++;
      }
    }

    db.exec('COMMIT');
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'db.table.create',
      tableName,
      `${columns.length} columnas${insertedCount > 0 ? `, ${insertedCount} filas importadas` : ''}`
    );
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `creación de tabla ${tableName}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.status(201).json({ ok: true, tableName, insertedCount, autoExport });
  } catch (err) {
    db.exec('ROLLBACK');
    const message = err instanceof Error ? err.message : 'No se pudo crear la tabla.';
    res.status(422).json({ error: message });
  }
});

app.post(
  '/api/db/tables/import-sql',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
    const rawSql = String(req.body?.sql ?? '').trim();
    if (!rawSql) {
      res.status(422).json({ error: 'Pega una sentencia CREATE TABLE válida.' });
      return;
    }

    const cleaned = rawSql
      .replace(/--.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim();

    if (cleaned.replace(/;+$/, '').includes(';')) {
      res.status(422).json({ error: 'Solo se admite una sentencia CREATE TABLE a la vez.' });
      return;
    }

    const match = cleaned.match(
      /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s*\(([\s\S]+)\)\s*;?$/i
    );
    if (!match) {
      res.status(422).json({
        error: 'Formato no reconocido. Usa sintaxis estándar: CREATE TABLE nombre (col1 TEXT, col2 INTEGER);',
      });
      return;
    }

    const tableName = match[1];
    const bodySql = match[2];

    if (!isValidIdentifier(tableName) || INTERNAL_TABLES.has(tableName.toLowerCase())) {
      res.status(422).json({ error: 'Nombre de tabla inválido o reservado.' });
      return;
    }
    if (getApplicationTables().some((t) => t.name.toLowerCase() === tableName.toLowerCase())) {
      res.status(409).json({ error: `La tabla "${tableName}" ya existe.` });
      return;
    }

    // Split top-level comma definitions respecting parentheses
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    for (const ch of bodySql) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) {
        if (current.trim()) parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());

    const colDefs: string[] = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT'];
    const seenCols = new Set<string>(['id']);
    let parsedColCount = 0;

    for (const part of parts) {
      if (/^(PRIMARY\s+KEY|CONSTRAINT|UNIQUE\s*\(|FOREIGN\s+KEY|INDEX|KEY)\b/i.test(part)) {
        continue;
      }
      const colMatch = part.match(
        /^[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z]+)(?:\s*\([^)]*\))?(.*)$/i
      );
      if (!colMatch) {
        res.status(422).json({ error: `No se pudo interpretar la definición: "${part}"` });
        return;
      }

      const colName = colMatch[1];
      const rawType = colMatch[2].toUpperCase();
      const rest = (colMatch[3] ?? '').toUpperCase();

      if (colName.toLowerCase() === 'id' && rest.includes('PRIMARY KEY')) {
        continue;
      }
      if (!isValidIdentifier(colName) || seenCols.has(colName.toLowerCase())) {
        res.status(422).json({ error: `Columna inválida o duplicada: ${colName}` });
        return;
      }

      let mappedType = 'TEXT';
      if (['INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT', 'SERIAL'].includes(rawType)) {
        mappedType = 'INTEGER';
      } else if (['REAL', 'FLOAT', 'DOUBLE', 'DECIMAL', 'NUMERIC'].includes(rawType)) {
        mappedType = 'REAL';
      } else if (['BOOL', 'BOOLEAN'].includes(rawType)) {
        mappedType = 'INTEGER';
      }

      const isNotNull = /\bNOT\s+NULL\b/.test(rest);
      const isUnique = /\bUNIQUE\b/.test(rest);
      seenCols.add(colName.toLowerCase());
      parsedColCount++;
      colDefs.push(
        `${quoteIdent(colName)} ${mappedType}${isNotNull ? ' NOT NULL' : ''}${isUnique ? ' UNIQUE' : ''}`
      );
    }

    if (parsedColCount === 0) {
      res.status(422).json({ error: 'La sentencia debe definir al menos una columna de datos.' });
      return;
    }

    db.exec(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs.join(', ')})`);
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.table.import_sql', tableName, `${parsedColCount} columnas`);
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `importación SQL ${tableName}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.status(201).json({ ok: true, tableName, autoExport });
  }
);

app.post(
  '/api/db/tables/:table/columns',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
    const tableName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
      return;
    }

    const colName = String(req.body?.name ?? '').trim();
    const colType = String(req.body?.type ?? 'TEXT').toUpperCase();
    if (!isValidIdentifier(colName)) {
      res.status(422).json({ error: 'Nombre de columna inválido.' });
      return;
    }
    if (tableMeta.columns.some((c) => c.name.toLowerCase() === colName.toLowerCase())) {
      res.status(409).json({ error: `La columna "${colName}" ya existe.` });
      return;
    }
    if (!ALLOWED_COLUMN_TYPES.has(colType)) {
      res.status(422).json({ error: 'Tipo de columna no soportado.' });
      return;
    }

    const sqlType = colType === 'BOOLEAN' ? 'INTEGER' : colType === 'DATETIME' ? 'TEXT' : colType;
    db.exec(`ALTER TABLE ${quoteIdent(tableMeta.name)} ADD COLUMN ${quoteIdent(colName)} ${sqlType}`);
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.column.add', `${tableMeta.name}.${colName}`, colType);
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `nueva columna ${tableMeta.name}.${colName}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.status(201).json({ ok: true, autoExport });
  }
);

app.put(
  '/api/db/tables/:table',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
    const currentName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === currentName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
      return;
    }

    const newTableName = String(req.body?.newTableName ?? currentName).trim();
    const columns = Array.isArray(req.body?.columns) ? req.body.columns : [];

    if (!isValidIdentifier(newTableName) || INTERNAL_TABLES.has(newTableName.toLowerCase())) {
      res.status(422).json({
        error: 'Nombre de tabla inválido o reservado (usa solo letras, números y guion bajo).',
      });
      return;
    }

    if (
      newTableName.toLowerCase() !== tableMeta.name.toLowerCase() &&
      getApplicationTables().some((t) => t.name.toLowerCase() === newTableName.toLowerCase())
    ) {
      res.status(409).json({ error: `Ya existe otra tabla llamada "${newTableName}".` });
      return;
    }

    if (columns.length === 0 || columns.length > 30) {
      res.status(422).json({ error: 'La tabla debe conservar entre 1 y 30 columnas de datos.' });
      return;
    }

    const existingColMap = new Map(
      tableMeta.columns.filter((c) => !c.pk).map((c) => [c.name, c])
    );
    const pkCol = tableMeta.columns.find((c) => c.pk)?.name ?? 'id';

    const colDefs: string[] = [`${quoteIdent(pkCol)} INTEGER PRIMARY KEY AUTOINCREMENT`];
    const insertCols: string[] = [quoteIdent(pkCol)];
    const selectExprs: string[] = [quoteIdent(pkCol)];
    const seenNewCols = new Set<string>([pkCol.toLowerCase()]);
    const seenOriginals = new Set<string>();
    const renamedColumns: { from: string; to: string }[] = [];

    for (const col of columns) {
      const name = String(col?.name ?? '').trim();
      const originalName = col?.originalName ? String(col.originalName).trim() : undefined;
      const colType = String(col?.type ?? 'TEXT').toUpperCase();
      const required = Boolean(col?.required);
      const unique = Boolean(col?.unique);

      if (!isValidIdentifier(name) || seenNewCols.has(name.toLowerCase())) {
        res.status(422).json({ error: `Nombre de columna inválido o duplicado: ${name}` });
        return;
      }
      if (!ALLOWED_COLUMN_TYPES.has(colType)) {
        res.status(422).json({ error: `Tipo de columna no soportado: ${colType}` });
        return;
      }
      if (originalName) {
        if (!existingColMap.has(originalName)) {
          res.status(422).json({ error: `La columna original "${originalName}" no existe.` });
          return;
        }
        if (seenOriginals.has(originalName)) {
          res.status(422).json({ error: `La columna original "${originalName}" está duplicada.` });
          return;
        }
        seenOriginals.add(originalName);
      }

      seenNewCols.add(name.toLowerCase());
      const sqlType = colType === 'BOOLEAN' ? 'INTEGER' : colType === 'DATETIME' ? 'TEXT' : colType;
      colDefs.push(
        `${quoteIdent(name)} ${sqlType}${required ? ' NOT NULL' : ''}${unique ? ' UNIQUE' : ''}`
      );
      insertCols.push(quoteIdent(name));

      if (originalName) {
        const prevCol = existingColMap.get(originalName)!;
        const prevSqlType = prevCol.type.toUpperCase().includes('INT')
          ? 'INTEGER'
          : prevCol.type.toUpperCase().includes('REAL') ||
              prevCol.type.toUpperCase().includes('FLOAT') ||
              prevCol.type.toUpperCase().includes('DOUBLE')
            ? 'REAL'
            : 'TEXT';
        selectExprs.push(
          prevSqlType === sqlType
            ? quoteIdent(originalName)
            : `CAST(${quoteIdent(originalName)} AS ${sqlType})`
        );
        if (originalName !== name) {
          renamedColumns.push({ from: originalName, to: name });
        }
      } else if (required) {
        selectExprs.push(sqlType === 'INTEGER' || sqlType === 'REAL' ? '0' : "''");
      } else {
        selectExprs.push('NULL');
      }
    }

    const tmpName = `__tmp_edit_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const oldIdent = quoteIdent(tableMeta.name);
    const tmpIdent = quoteIdent(tmpName);
    const newIdent = quoteIdent(newTableName);

    db.exec('BEGIN');
    try {
      db.exec(`CREATE TABLE ${tmpIdent} (${colDefs.join(', ')})`);
      db.exec(
        `INSERT INTO ${tmpIdent} (${insertCols.join(', ')}) SELECT ${selectExprs.join(', ')} FROM ${oldIdent}`
      );
      db.exec(`DROP TABLE ${oldIdent}`);
      db.exec(`ALTER TABLE ${tmpIdent} RENAME TO ${newIdent}`);

      if (tableMeta.name !== newTableName) {
        db.prepare('UPDATE dashboard_widgets SET table_name = ? WHERE table_name = ?').run(
          newTableName,
          tableMeta.name
        );
        db.prepare('UPDATE table_calculated_columns SET table_name = ? WHERE table_name = ?').run(
          newTableName,
          tableMeta.name
        );
      }
      if (renamedColumns.length > 0) {
        const renameMap = new Map(renamedColumns.map((rc) => [rc.from, rc.to]));
        const widgets = db
          .prepare('SELECT id, config_json FROM dashboard_widgets WHERE table_name = ?')
          .all(newTableName) as { id: number; config_json: string }[];
        const updateWidgetStmt = db.prepare(
          'UPDATE dashboard_widgets SET config_json = ? WHERE id = ?'
        );
        for (const w of widgets) {
          try {
            const cfg = JSON.parse(w.config_json) as Record<string, unknown>;
            let changed = false;
            for (const key of ['column', 'groupBy', 'valueColumn', 'xColumn', 'yColumn']) {
              const currentVal = cfg[key];
              if (typeof currentVal === 'string' && renameMap.has(currentVal)) {
                cfg[key] = renameMap.get(currentVal);
                changed = true;
              }
            }
            if (Array.isArray(cfg.columns)) {
              const nextCols = cfg.columns.map((c) =>
                typeof c === 'string' && renameMap.has(c) ? renameMap.get(c) : c
              );
              cfg.columns = nextCols;
              changed = true;
            }
            if (changed) {
              updateWidgetStmt.run(JSON.stringify(cfg), w.id);
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      const rawMsg = err instanceof Error ? err.message : 'Error al actualizar la estructura.';
      const friendlyMsg = rawMsg.includes('NOT NULL')
        ? 'No se pudo marcar como obligatoria una columna que contiene valores vacíos en filas existentes.'
        : rawMsg.includes('UNIQUE')
          ? 'No se pudo aplicar restricción única porque existen valores duplicados en esa columna.'
          : rawMsg;
      res.status(422).json({ error: friendlyMsg });
      return;
    }

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'db.table.update',
      newTableName,
      currentName !== newTableName
        ? `Renombrada desde ${currentName} (${columns.length} columnas)`
        : `${columns.length} columnas actualizadas`
    );
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `edición de tabla ${newTableName}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.json({ ok: true, tableName: newTableName, autoExport });
  }
);

app.delete(
  '/api/db/tables/:table',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
    const tableName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
      return;
    }

    db.exec(`DROP TABLE ${quoteIdent(tableMeta.name)}`);
    db.prepare('DELETE FROM table_calculated_columns WHERE table_name = ?').run(tableMeta.name);
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.table.drop', tableMeta.name, 'Tabla eliminada');
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `eliminación de tabla ${tableMeta.name}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.json({ ok: true, autoExport });
  }
);

app.post(
  '/api/db/tables/bulk-delete',
  requireAuth,
  requirePermission('db.schema'),
  requireSection('database'),
  async (req: AuthedRequest, res) => {
    const rawTables = Array.isArray(req.body?.tables) ? req.body.tables : [];
    const requestedNames = Array.from(
      new Set(
        rawTables
          .map((item: unknown) => String(item ?? '').trim())
          .filter((name: string) => name.length > 0)
      )
    ) as string[];

    if (requestedNames.length === 0) {
      res.status(422).json({ error: 'Selecciona al menos una tabla para eliminar.' });
      return;
    }
    if (requestedNames.length > 50) {
      res.status(422).json({ error: 'Solo puedes eliminar hasta 50 tablas en una misma operación.' });
      return;
    }

    const appTablesMap = new Map(
      getApplicationTables().map((t) => [t.name.toLowerCase(), t.name])
    );

    const validatedTables: string[] = [];
    for (const rawName of requestedNames) {
      if (!isValidIdentifier(rawName) || INTERNAL_TABLES.has(rawName.toLowerCase())) {
        res.status(422).json({ error: `Tabla inválida o protegida: ${rawName}` });
        return;
      }
      const exactName = appTablesMap.get(rawName.toLowerCase());
      if (!exactName) {
        res.status(404).json({ error: `La tabla "${rawName}" no existe o está protegida.` });
        return;
      }
      validatedTables.push(exactName);
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const tableName of validatedTables) {
        db.exec(`DROP TABLE ${quoteIdent(tableName)}`);
        db.prepare('DELETE FROM table_calculated_columns WHERE table_name = ?').run(tableName);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      const message = err instanceof Error ? err.message : 'No se pudieron eliminar las tablas seleccionadas.';
      res.status(500).json({ error: message });
      return;
    }

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'db.table.bulk_drop',
      validatedTables.join(', ').slice(0, 120),
      `${validatedTables.length} tabla(s) eliminadas`
    );

    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `eliminación múltiple (${validatedTables.length} tablas)`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });

    res.json({
      ok: true,
      deletedTables: validatedTables,
      count: validatedTables.length,
      autoExport,
    });
  }
);

app.get(
  '/api/db/tables/:table/distinct',
  requireAuth,
  requirePermission('db.read'),
  requireAnySection(['dashboard', 'database', 'reports']),
  (req, res) => {
  const tableName = String(req.params.table ?? '');
  const tableMeta = getApplicationTables().find((t) => t.name === tableName);
  if (!tableMeta) {
    res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
    return;
  }

  const requestedCol = req.query.column ? String(req.query.column) : '';
  const safeTable = quoteIdent(tableMeta.name);

  if (requestedCol) {
    const colMeta = tableMeta.columns.find((c) => c.name === requestedCol);
    if (!colMeta) {
      res.status(422).json({ error: 'Columna inválida.' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT DISTINCT CAST(${quoteIdent(colMeta.name)} AS TEXT) AS val
         FROM ${safeTable}
         WHERE ${quoteIdent(colMeta.name)} IS NOT NULL AND TRIM(CAST(${quoteIdent(colMeta.name)} AS TEXT)) <> ''
         ORDER BY val ASC
         LIMIT 100`
      )
      .all() as { val: string }[];
    res.json({ column: colMeta.name, values: rows.map((r) => String(r.val)) });
    return;
  }

  const valuesByColumn: Record<string, string[]> = {};
  for (const col of tableMeta.columns) {
    const rows = db
      .prepare(
        `SELECT DISTINCT CAST(${quoteIdent(col.name)} AS TEXT) AS val
         FROM ${safeTable}
         WHERE ${quoteIdent(col.name)} IS NOT NULL AND TRIM(CAST(${quoteIdent(col.name)} AS TEXT)) <> ''
         ORDER BY val ASC
         LIMIT 100`
      )
      .all() as { val: string }[];
    valuesByColumn[col.name] = rows.map((r) => String(r.val));
  }

  res.json({ table: tableMeta.name, valuesByColumn });
});

app.get(
  '/api/db/tables/:table/rows',
  requireAuth,
  requirePermission('db.read'),
  requireAnySection(['database', 'reports']),
  (req, res) => {
  const tableName = String(req.params.table ?? '');
  const tableMeta = getApplicationTables().find((t) => t.name === tableName);
  if (!tableMeta) {
    res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
    return;
  }

  const search = String(req.query.search ?? '').trim();
  const filterColumn = String(req.query.filterColumn ?? '').trim();
  const filterValue = String(req.query.filterValue ?? '');
  const safeTable = quoteIdent(tableMeta.name);
  const pkCol = tableMeta.columns.find((c) => c.pk)?.name ?? 'id';

  const whereParts: string[] = [];
  const params: (string | number | null)[] = [];

  if (filterColumn && filterValue !== '') {
    const validCol = tableMeta.columns.find((c) => c.name === filterColumn);
    if (!validCol) {
      res.status(422).json({ error: 'Columna de filtro no válida.' });
      return;
    }
    whereParts.push(`CAST(${quoteIdent(validCol.name)} AS TEXT) = ?`);
    params.push(filterValue);
  }

  if (search) {
    const searchableCols = tableMeta.columns.map((c) => `CAST(${quoteIdent(c.name)} AS TEXT) LIKE ?`);
    whereParts.push(`(${searchableCols.join(' OR ')})`);
    for (let i = 0; i < searchableCols.length; i++) {
      params.push(`%${search}%`);
    }
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM ${safeTable} ${whereSql} ORDER BY ${quoteIdent(pkCol)} DESC LIMIT 1000`)
    .all(...params) as Record<string, unknown>[];

  res.json({ table: tableMeta, rows });
});

app.post(
  '/api/db/tables/:table/rows',
  requireAuth,
  requirePermission('db.write'),
  (req: AuthedRequest, res) => {
    const tableName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const editableCols = tableMeta.columns.filter((c) => !c.pk);
    const colsToInsert: string[] = [];
    const values: unknown[] = [];

    for (const col of editableCols) {
      if (Object.prototype.hasOwnProperty.call(body, col.name)) {
        const val = body[col.name];
        if (col.notnull && (val === null || val === undefined || String(val).trim() === '')) {
          res.status(422).json({ error: `El campo "${col.name}" es obligatorio.` });
          return;
        }
        colsToInsert.push(col.name);
        values.push(val === '' ? null : val);
      } else if (col.notnull && col.name !== 'created_at') {
        res.status(422).json({ error: `Falta el campo obligatorio "${col.name}".` });
        return;
      }
    }

    if (colsToInsert.length === 0) {
      res.status(422).json({ error: 'No se enviaron columnas válidas para insertar.' });
      return;
    }

    const safeCols = colsToInsert.map(quoteIdent).join(', ');
    const placeholders = colsToInsert.map(() => '?').join(', ');
    try {
      const info = db
        .prepare(`INSERT INTO ${quoteIdent(tableMeta.name)} (${safeCols}) VALUES (${placeholders})`)
        .run(...(values as (string | number | null)[]));

      logAudit(
        req.user!.id,
        getUserDisplayIdentifier(req.user!),
        'db.row.insert',
        `${tableMeta.name}/${info.lastInsertRowid}`,
        `${colsToInsert.length} campos`
      );
      const autoExport = triggerAutoExportToPhpMyAdmin({
        actorId: req.user!.id,
        actorEmail: getUserDisplayIdentifier(req.user!),
        reason: `nuevo registro en ${tableMeta.name}`,
        isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
      });
      res.status(201).json({ ok: true, id: Number(info.lastInsertRowid), autoExport });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error al insertar registro.';
      res.status(422).json({ error: message });
    }
  }
);

app.patch(
  '/api/db/tables/:table/rows/:rowId',
  requireAuth,
  requirePermission('db.write'),
  (req: AuthedRequest, res) => {
    const tableName = String(req.params.table ?? '');
    const rowId = Number(req.params.rowId);
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta || !Number.isInteger(rowId) || rowId <= 0) {
      res.status(404).json({ error: 'Tabla o registro inválido.' });
      return;
    }

    const pkCol = tableMeta.columns.find((c) => c.pk)?.name ?? 'id';
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const editableCols = tableMeta.columns.filter((c) => !c.pk);
    const setParts: string[] = [];
    const values: (string | number | null)[] = [];

    for (const col of editableCols) {
      if (Object.prototype.hasOwnProperty.call(body, col.name)) {
        const val = body[col.name];
        if (col.notnull && (val === null || val === undefined || String(val).trim() === '')) {
          res.status(422).json({ error: `El campo "${col.name}" no puede quedar vacío.` });
          return;
        }
        setParts.push(`${quoteIdent(col.name)} = ?`);
        values.push(val === '' ? null : (val as string | number | null));
      }
    }

    if (setParts.length === 0) {
      res.status(422).json({ error: 'No hay cambios válidos para aplicar.' });
      return;
    }

    values.push(rowId);
    try {
      db.prepare(
        `UPDATE ${quoteIdent(tableMeta.name)} SET ${setParts.join(', ')} WHERE ${quoteIdent(pkCol)} = ?`
      ).run(...values);

      logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.row.update', `${tableMeta.name}/${rowId}`, 'Registro actualizado');
      const autoExport = triggerAutoExportToPhpMyAdmin({
        actorId: req.user!.id,
        actorEmail: getUserDisplayIdentifier(req.user!),
        reason: `actualización en ${tableMeta.name}`,
        isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
      });
      res.json({ ok: true, autoExport });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error al actualizar registro.';
      res.status(422).json({ error: message });
    }
  }
);

app.delete(
  '/api/db/tables/:table/rows/:rowId',
  requireAuth,
  requirePermission('db.write'),
  (req: AuthedRequest, res) => {
    const tableName = String(req.params.table ?? '');
    const rowId = Number(req.params.rowId);
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta || !Number.isInteger(rowId) || rowId <= 0) {
      res.status(404).json({ error: 'Tabla o registro inválido.' });
      return;
    }

    const pkCol = tableMeta.columns.find((c) => c.pk)?.name ?? 'id';
    db.prepare(`DELETE FROM ${quoteIdent(tableMeta.name)} WHERE ${quoteIdent(pkCol)} = ?`).run(rowId);
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.row.delete', `${tableMeta.name}/${rowId}`, 'Registro eliminado');
    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `eliminación en ${tableMeta.name}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });
    res.json({ ok: true, autoExport });
  }
);

const VALID_FORMULA_FORMATS = new Set(['number', 'currency', 'percent', 'text']);

app.get(
  '/api/db/tables/:table/formulas',
  requireAuth,
  requirePermission('db.read'),
  requireSection('database'),
  (req, res) => {
    const tableName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
      return;
    }

    const formulas = db
      .prepare(
        `SELECT id, table_name, column_name, formula, format, decimals, base_row, cell_mode, position
         FROM table_calculated_columns
         WHERE table_name = ?
         ORDER BY position ASC, id ASC`
      )
      .all(tableMeta.name);

    res.json({ formulas });
  }
);

app.post(
  '/api/db/tables/:table/formulas',
  requireAuth,
  requireSection('database'),
  (req: AuthedRequest, res) => {
    const perms = req.user?.permissions ?? [];
    if (!perms.includes('db.write') && !perms.includes('db.schema')) {
      res.status(403).json({ error: 'Necesitas permiso db.write o db.schema para crear cálculos.' });
      return;
    }

    const tableName = String(req.params.table ?? '');
    const tableMeta = getApplicationTables().find((t) => t.name === tableName);
    if (!tableMeta) {
      res.status(404).json({ error: 'Tabla no encontrada o protegida.' });
      return;
    }

    const columnName = String(req.body?.columnName ?? '').trim();
    const formula = String(req.body?.formula ?? '').trim();
    const format = String(req.body?.format ?? 'number').trim();
    const decimalsRaw = Number.parseInt(String(req.body?.decimals ?? '2'), 10);
    const decimals = Number.isFinite(decimalsRaw) ? Math.max(0, Math.min(6, decimalsRaw)) : 2;
    const baseRowRaw = Number.parseInt(String(req.body?.baseRow ?? '1'), 10);
    const baseRow = Number.isFinite(baseRowRaw) && baseRowRaw >= 1 ? Math.min(100000, baseRowRaw) : 1;
    const cellMode = req.body?.cellMode === 'fixed' ? 'fixed' : 'relative';
    const editId = req.body?.id ? Number.parseInt(String(req.body.id), 10) : null;

    if (!isValidIdentifier(columnName)) {
      res.status(422).json({
        error: 'Nombre de columna calculada inválido (usa solo letras, números y guion bajo).',
      });
      return;
    }
    if (tableMeta.columns.some((c) => c.name.toLowerCase() === columnName.toLowerCase())) {
      res.status(409).json({
        error: `Ya existe una columna real llamada "${columnName}" en esta tabla.`,
      });
      return;
    }
    if (!formula || formula.length > 500) {
      res.status(422).json({ error: 'La fórmula debe tener entre 1 y 500 caracteres.' });
      return;
    }
    if (!VALID_FORMULA_FORMATS.has(format)) {
      res.status(422).json({ error: 'Formato de resultado no soportado.' });
      return;
    }

    const normalizedFormula = formula.startsWith('=') ? formula : `=${formula}`;

    try {
      if (editId && Number.isFinite(editId)) {
        const existing = db
          .prepare('SELECT id FROM table_calculated_columns WHERE id = ? AND table_name = ?')
          .get(editId, tableMeta.name) as { id: number } | undefined;
        if (!existing) {
          res.status(404).json({ error: 'Cálculo no encontrado.' });
          return;
        }
        db.prepare(
          `UPDATE table_calculated_columns
           SET column_name = ?, formula = ?, format = ?, decimals = ?, base_row = ?, cell_mode = ?
           WHERE id = ? AND table_name = ?`
        ).run(columnName, normalizedFormula, format, decimals, baseRow, cellMode, editId, tableMeta.name);
      } else {
        const posRow = db
          .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS nextPos FROM table_calculated_columns WHERE table_name = ?')
          .get(tableMeta.name) as { nextPos: number };
        db.prepare(
          `INSERT INTO table_calculated_columns (table_name, column_name, formula, format, decimals, base_row, cell_mode, position, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(table_name, column_name) DO UPDATE SET
             formula = excluded.formula,
             format = excluded.format,
             decimals = excluded.decimals,
             base_row = excluded.base_row,
             cell_mode = excluded.cell_mode`
        ).run(
          tableMeta.name,
          columnName,
          normalizedFormula,
          format,
          decimals,
          baseRow,
          cellMode,
          posRow.nextPos,
          req.user!.id
        );
      }

      logAudit(
        req.user!.id,
        getUserDisplayIdentifier(req.user!),
        'db.formula.save',
        `${tableMeta.name}.${columnName}`,
        normalizedFormula
      );

      const formulas = db
        .prepare(
          `SELECT id, table_name, column_name, formula, format, decimals, base_row, cell_mode, position
           FROM table_calculated_columns
           WHERE table_name = ?
           ORDER BY position ASC, id ASC`
        )
        .all(tableMeta.name);

      const autoExport = triggerAutoExportToPhpMyAdmin({
        actorId: req.user!.id,
        actorEmail: getUserDisplayIdentifier(req.user!),
        reason: `fórmula ${tableMeta.name}.${columnName}`,
        isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
      });

      res.status(201).json({ ok: true, formulas, autoExport });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar el cálculo.';
      res.status(422).json({ error: msg });
    }
  }
);

app.delete(
  '/api/db/tables/:table/formulas/:id',
  requireAuth,
  requireSection('database'),
  (req: AuthedRequest, res) => {
    const perms = req.user?.permissions ?? [];
    if (!perms.includes('db.write') && !perms.includes('db.schema')) {
      res.status(403).json({ error: 'Necesitas permiso db.write o db.schema para eliminar cálculos.' });
      return;
    }

    const tableName = String(req.params.table ?? '');
    const formulaId = Number.parseInt(String(req.params.id ?? ''), 10);
    if (!Number.isFinite(formulaId)) {
      res.status(422).json({ error: 'Identificador de cálculo inválido.' });
      return;
    }

    const existing = db
      .prepare('SELECT column_name FROM table_calculated_columns WHERE id = ? AND table_name = ?')
      .get(formulaId, tableName) as { column_name: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Cálculo no encontrado.' });
      return;
    }

    db.prepare('DELETE FROM table_calculated_columns WHERE id = ? AND table_name = ?').run(
      formulaId,
      tableName
    );
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'db.formula.delete',
      `${tableName}.${existing.column_name}`,
      'Columna calculada eliminada'
    );

    const autoExport = triggerAutoExportToPhpMyAdmin({
      actorId: req.user!.id,
      actorEmail: getUserDisplayIdentifier(req.user!),
      reason: `eliminación fórmula ${tableName}.${existing.column_name}`,
      isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
    });

    res.json({ ok: true, autoExport });
  }
);

app.post(
  '/api/db/sql',
  requireAuth,
  requirePermission('db.sql'),
  requireAnySection(['database', 'reports']),
  (req: AuthedRequest, res) => {
  const rawQuery = String(req.body?.query ?? '').trim();
  if (!rawQuery) {
    res.status(422).json({ error: 'Escribe una consulta SELECT para ejecutar.' });
    return;
  }

  const normalized = rawQuery.replace(/;+$/, '').trim();
  if (normalized.includes(';') || normalized.includes('--') || normalized.includes('/*')) {
    res.status(400).json({ error: 'Solo se permite una consulta SELECT simple sin comentarios ni múltiples sentencias.' });
    return;
  }

  if (!/^(SELECT|WITH)\b/i.test(normalized)) {
    res.status(403).json({ error: 'La consola SQL solo admite consultas de lectura (SELECT).' });
    return;
  }

  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|REPLACE|VACUUM|REINDEX)\b/i.test(normalized)) {
    res.status(403).json({ error: 'Palabra clave restringida detectada en la consulta.' });
    return;
  }

  const lower = normalized.toLowerCase();
  for (const restricted of INTERNAL_TABLES) {
    if (new RegExp(`\\b${restricted}\\b`, 'i').test(lower)) {
      res.status(403).json({
        error: `La tabla interna "${restricted}" está protegida y no puede consultarse desde la consola SQL.`,
      });
      return;
    }
  }

  const start = performance.now();
  try {
    const rows = db.prepare(normalized).all() as Record<string, unknown>[];
    const durationMs = Number((performance.now() - start).toFixed(2));
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'db.sql.query', 'sql-console', normalized.slice(0, 140));
    res.json({ columns, rows: rows.slice(0, 200), rowCount: rows.length, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error de sintaxis SQL.';
    res.status(400).json({ error: message });
  }
});

interface ReportDatasetColumn {
  key: string;
  label: string;
  sourceTable: string;
  type: string;
  isCalculated?: boolean;
}

function getValidCalculatedColumnsForTable(
  tableName: string,
  realColNames: string[]
): TableCalculatedColumn[] {
  if (INTERNAL_TABLES.has(tableName.toLowerCase())) {
    return [];
  }
  const hasTable = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'table_calculated_columns' LIMIT 1"
    )
    .get();
  if (!hasTable) return [];

  const rawCalcs = db
    .prepare(
      `SELECT id, table_name, column_name, formula, format, decimals, base_row, cell_mode, position
       FROM table_calculated_columns
       WHERE table_name = ?
       ORDER BY position ASC, id ASC`
    )
    .all(tableName) as unknown as TableCalculatedColumn[];

  const realSet = new Set(realColNames.map((n) => n.toLowerCase()));
  return rawCalcs.filter(
    (c) => isValidIdentifier(c.column_name) && !realSet.has(c.column_name.toLowerCase())
  );
}

function evaluateCalculatedColumnsForRows(
  tableName: string,
  realColNames: string[],
  rowsNewestFirst: Record<string, unknown>[]
): {
  calcColumns: { meta: TableCalculatedColumn; inferredType: 'REAL' | 'TEXT' }[];
  rowsWithCalcs: Record<string, unknown>[];
} {
  const validCalcs = getValidCalculatedColumnsForTable(tableName, realColNames);
  if (validCalcs.length === 0) {
    return { calcColumns: [], rowsWithCalcs: rowsNewestFirst };
  }

  const evalRows: Record<string, unknown>[] = rowsNewestFirst.map((r) => ({ ...r }));
  const outputRows: Record<string, unknown>[] = rowsNewestFirst.map((r) => ({ ...r }));
  const calcColumns: { meta: TableCalculatedColumn; inferredType: 'REAL' | 'TEXT' }[] = [];

  for (let cIdx = 0; cIdx < validCalcs.length; cIdx++) {
    const calc = validCalcs[cIdx];
    const gridColumns = [
      ...realColNames,
      ...validCalcs.slice(0, cIdx).map((c) => c.column_name),
    ];
    const baseRow = Number.isFinite(calc.base_row) && calc.base_row >= 1 ? calc.base_row : 1;
    const cellMode = calc.cell_mode === 'fixed' ? 'fixed' : 'relative';

    let hasTextOrBoolValue = calc.format === 'text';

    for (let i = 0; i < evalRows.length; i++) {
      const res = evaluateExcelFormula(calc.formula, evalRows[i], evalRows, {
        gridColumns,
        rowIndex: i + 1,
        baseRow,
        cellMode,
      });

      if (res.error || res.value === null || res.value === undefined || res.value === '') {
        outputRows[i][calc.column_name] = null;
        evalRows[i][calc.column_name] = null;
      } else if (typeof res.value === 'boolean') {
        hasTextOrBoolValue = true;
        const boolLabel = res.value ? 'Sí' : 'No';
        outputRows[i][calc.column_name] = boolLabel;
        evalRows[i][calc.column_name] = res.value;
      } else if (typeof res.value === 'number') {
        if (Number.isFinite(res.value)) {
          outputRows[i][calc.column_name] = res.value;
          evalRows[i][calc.column_name] = res.value;
        } else {
          outputRows[i][calc.column_name] = null;
          evalRows[i][calc.column_name] = null;
        }
      } else {
        const strVal = String(res.value);
        const asNum = Number(strVal.trim());
        if (calc.format !== 'text' && strVal.trim() !== '' && Number.isFinite(asNum)) {
          outputRows[i][calc.column_name] = asNum;
          evalRows[i][calc.column_name] = asNum;
        } else {
          hasTextOrBoolValue = true;
          outputRows[i][calc.column_name] = strVal;
          evalRows[i][calc.column_name] = strVal;
        }
      }
    }

    calcColumns.push({
      meta: calc,
      inferredType: hasTextOrBoolValue ? 'TEXT' : 'REAL',
    });
  }

  return { calcColumns, rowsWithCalcs: outputRows };
}

app.post(
  '/api/reports/dataset',
  requireAuth,
  requirePermission('db.read'),
  requireSection('reports'),
  (req: AuthedRequest, res) => {
    const rawTables = Array.isArray(req.body?.tables) ? req.body.tables : [];
    const requestedTables = Array.from(
      new Set(rawTables.map((t: unknown) => String(t ?? '').trim()).filter(Boolean))
    ) as string[];

    if (requestedTables.length === 0 || requestedTables.length > 6) {
      res.status(422).json({ error: 'Selecciona entre 1 y 6 tablas para analizar.' });
      return;
    }

    const appTables = getApplicationTables();
    const tableMap = new Map(appTables.map((t) => [t.name, t]));
    const selectedMetas = [];
    for (const tName of requestedTables) {
      if (!isValidIdentifier(tName) || INTERNAL_TABLES.has(tName.toLowerCase())) {
        res.status(422).json({ error: `Tabla inválida o protegida: ${tName}` });
        return;
      }
      const meta = tableMap.get(tName);
      if (!meta) {
        res.status(404).json({ error: `La tabla "${tName}" no existe.` });
        return;
      }
      selectedMetas.push(meta);
    }

    const rawMode = String(req.body?.mode ?? 'single');
    const mode: 'single' | 'union' | 'join' =
      selectedMetas.length === 1
        ? 'single'
        : rawMode === 'join' || rawMode === 'union'
          ? rawMode
          : 'union';

    const MAX_ROWS = 3000;

    try {
      if (mode === 'single') {
        const meta = selectedMetas[0];
        const pkCol = meta.columns.find((c) => c.pk)?.name ?? 'id';
        const rawRows = db
          .prepare(`SELECT * FROM ${quoteIdent(meta.name)} ORDER BY ${quoteIdent(pkCol)} DESC LIMIT ?`)
          .all(MAX_ROWS) as Record<string, unknown>[];

        const realColNames = meta.columns.map((c) => c.name);
        const { calcColumns, rowsWithCalcs } = evaluateCalculatedColumnsForRows(
          meta.name,
          realColNames,
          rawRows
        );

        const columns: ReportDatasetColumn[] = [
          ...meta.columns.map((c) => ({
            key: c.name,
            label: c.name,
            sourceTable: meta.name,
            type: c.type,
            isCalculated: false,
          })),
          ...calcColumns.map((cc) => ({
            key: cc.meta.column_name,
            label: cc.meta.column_name,
            sourceTable: meta.name,
            type: cc.inferredType,
            isCalculated: true,
          })),
        ];

        res.json({
          mode,
          columns,
          rows: rowsWithCalcs,
          totalSourceRows: meta.rowCount,
          truncated: meta.rowCount > rowsWithCalcs.length,
        });
        return;
      }

      if (mode === 'union') {
        const colSet = new Map<string, ReportDatasetColumn>();
        colSet.set('tabla_origen', {
          key: 'tabla_origen',
          label: 'tabla_origen',
          sourceTable: 'sistema',
          type: 'TEXT',
          isCalculated: false,
        });

        const perTableLimit = Math.max(200, Math.floor(MAX_ROWS / selectedMetas.length));
        const evaluatedPerTable: {
          meta: (typeof selectedMetas)[number];
          rows: Record<string, unknown>[];
        }[] = [];
        let totalSourceRows = 0;

        for (const meta of selectedMetas) {
          totalSourceRows += meta.rowCount;
          const pkCol = meta.columns.find((c) => c.pk)?.name ?? 'id';
          const tableRows = db
            .prepare(
              `SELECT * FROM ${quoteIdent(meta.name)} ORDER BY ${quoteIdent(pkCol)} DESC LIMIT ?`
            )
            .all(perTableLimit) as Record<string, unknown>[];

          const { calcColumns, rowsWithCalcs } = evaluateCalculatedColumnsForRows(
            meta.name,
            meta.columns.map((c) => c.name),
            tableRows
          );

          for (const c of meta.columns) {
            if (!colSet.has(c.name)) {
              colSet.set(c.name, {
                key: c.name,
                label: c.name,
                sourceTable: meta.name,
                type: c.type,
                isCalculated: false,
              });
            }
          }

          for (const cc of calcColumns) {
            if (!colSet.has(cc.meta.column_name)) {
              colSet.set(cc.meta.column_name, {
                key: cc.meta.column_name,
                label: cc.meta.column_name,
                sourceTable: meta.name,
                type: cc.inferredType,
                isCalculated: true,
              });
            }
          }

          evaluatedPerTable.push({ meta, rows: rowsWithCalcs });
        }

        const columns = Array.from(colSet.values());
        const combinedRows: Record<string, unknown>[] = [];

        for (const item of evaluatedPerTable) {
          for (const r of item.rows) {
            const normalized: Record<string, unknown> = { tabla_origen: item.meta.name };
            for (const col of columns) {
              if (col.key === 'tabla_origen') continue;
              normalized[col.key] = Object.prototype.hasOwnProperty.call(r, col.key)
                ? r[col.key]
                : null;
            }
            combinedRows.push(normalized);
          }
        }

        res.json({
          mode,
          columns,
          rows: combinedRows.slice(0, MAX_ROWS),
          totalSourceRows,
          truncated: totalSourceRows > combinedRows.length,
        });
        return;
      }

      // Relational JOIN mode
      const rawJoins = Array.isArray(req.body?.joins) ? req.body.joins : [];
      const baseMeta = selectedMetas[0];
      const aliasMap = new Map<string, string>([[baseMeta.name, 't0']]);
      const joinClauses: string[] = [];
      const orderedJoinedMetas = [baseMeta];

      for (let i = 1; i < selectedMetas.length; i++) {
        const targetMeta = selectedMetas[i];
        const joinCfg = rawJoins.find((j: unknown) => {
          if (!j || typeof j !== 'object') return false;
          return String((j as Record<string, unknown>).table ?? '') === targetMeta.name;
        }) as Record<string, unknown> | undefined;

        const leftTableName = String(joinCfg?.leftTable ?? baseMeta.name).trim();
        const leftAlias = aliasMap.get(leftTableName);
        const leftMeta = tableMap.get(leftTableName);
        if (!leftAlias || !leftMeta) {
          res.status(422).json({
            error: `Tabla izquierda inválida en la relación con "${targetMeta.name}".`,
          });
          return;
        }

        // Default fallback join column: first common column name or primary key
        const defaultShared =
          targetMeta.columns.find((rc) =>
            leftMeta.columns.some((lc) => lc.name.toLowerCase() === rc.name.toLowerCase())
          )?.name ??
          targetMeta.columns[0]?.name ??
          'id';

        const leftCol = String(joinCfg?.leftColumn ?? defaultShared).trim();
        const rightCol = String(joinCfg?.rightColumn ?? defaultShared).trim();
        const joinKind = String(joinCfg?.joinKind ?? 'left').toLowerCase() === 'inner' ? 'INNER JOIN' : 'LEFT JOIN';

        if (!leftMeta.columns.some((c) => c.name === leftCol)) {
          res.status(422).json({
            error: `La columna "${leftCol}" no existe en la tabla "${leftMeta.name}".`,
          });
          return;
        }
        if (!targetMeta.columns.some((c) => c.name === rightCol)) {
          res.status(422).json({
            error: `La columna "${rightCol}" no existe en la tabla "${targetMeta.name}".`,
          });
          return;
        }

        const rightAlias = `t${i}`;
        aliasMap.set(targetMeta.name, rightAlias);
        orderedJoinedMetas.push(targetMeta);
        joinClauses.push(
          `${joinKind} ${quoteIdent(targetMeta.name)} AS ${rightAlias} ON LOWER(TRIM(CAST(${leftAlias}.${quoteIdent(leftCol)} AS TEXT))) = LOWER(TRIM(CAST(${rightAlias}.${quoteIdent(rightCol)} AS TEXT)))`
        );
      }

      // Pre-evaluate calculated columns per joined table (preserving UI grid row coordinates)
      const calcByTable = new Map<
        string,
        {
          pkCol: string;
          pkAlias: string;
          calcColumns: { meta: TableCalculatedColumn; inferredType: 'REAL' | 'TEXT' }[];
          byPk: Map<string, Record<string, unknown>>;
        }
      >();

      const colCountByName = new Map<string, number>();
      for (let mIdx = 0; mIdx < orderedJoinedMetas.length; mIdx++) {
        const m = orderedJoinedMetas[mIdx];
        for (const c of m.columns) {
          colCountByName.set(c.name, (colCountByName.get(c.name) ?? 0) + 1);
        }
        const pkCol = m.columns.find((c) => c.pk)?.name ?? 'id';
        const validCalcs = getValidCalculatedColumnsForTable(
          m.name,
          m.columns.map((c) => c.name)
        );
        if (validCalcs.length > 0) {
          const tRows = db
            .prepare(`SELECT * FROM ${quoteIdent(m.name)} ORDER BY ${quoteIdent(pkCol)} DESC LIMIT ?`)
            .all(MAX_ROWS) as Record<string, unknown>[];
          const evaluated = evaluateCalculatedColumnsForRows(
            m.name,
            m.columns.map((c) => c.name),
            tRows
          );
          const byPk = new Map<string, Record<string, unknown>>();
          for (const er of evaluated.rowsWithCalcs) {
            const pkVal = er[pkCol];
            if (pkVal !== null && pkVal !== undefined) {
              byPk.set(String(pkVal), er);
            }
          }
          for (const cc of evaluated.calcColumns) {
            colCountByName.set(
              cc.meta.column_name,
              (colCountByName.get(cc.meta.column_name) ?? 0) + 1
            );
          }
          calcByTable.set(m.name, {
            pkCol,
            pkAlias: `pk_ref_${mIdx}`,
            calcColumns: evaluated.calcColumns,
            byPk,
          });
        }
      }

      const selectParts: string[] = [];
      const outputColumns: ReportDatasetColumn[] = [];

      let aliasCounter = 0;
      const sqlKeyToOutputKey: { sqlAlias: string; outKey: string }[] = [];
      for (const m of orderedJoinedMetas) {
        const tAlias = aliasMap.get(m.name)!;
        const calcInfo = calcByTable.get(m.name);
        if (calcInfo && m.columns.some((c) => c.name === calcInfo.pkCol)) {
          selectParts.push(`${tAlias}.${quoteIdent(calcInfo.pkCol)} AS ${calcInfo.pkAlias}`);
        }
        for (const c of m.columns) {
          const sqlAlias = `c_${aliasCounter++}`;
          const outKey = `${m.name}.${c.name}`;
          const isDuplicated = (colCountByName.get(c.name) ?? 0) > 1;
          selectParts.push(`${tAlias}.${quoteIdent(c.name)} AS ${sqlAlias}`);
          sqlKeyToOutputKey.push({ sqlAlias, outKey });
          outputColumns.push({
            key: outKey,
            label: isDuplicated ? `${c.name} (${m.name})` : c.name,
            sourceTable: m.name,
            type: c.type,
            isCalculated: false,
          });
        }
        if (calcInfo) {
          for (const cc of calcInfo.calcColumns) {
            const outKey = `${m.name}.${cc.meta.column_name}`;
            const isDuplicated = (colCountByName.get(cc.meta.column_name) ?? 0) > 1;
            outputColumns.push({
              key: outKey,
              label: isDuplicated ? `${cc.meta.column_name} (${m.name})` : cc.meta.column_name,
              sourceTable: m.name,
              type: cc.inferredType,
              isCalculated: true,
            });
          }
        }
      }

      const basePk = baseMeta.columns.find((c) => c.pk)?.name ?? 'id';
      const sql = `SELECT ${selectParts.join(', ')} FROM ${quoteIdent(baseMeta.name)} AS t0 ${joinClauses.join(' ')} ORDER BY t0.${quoteIdent(basePk)} DESC LIMIT ?`;
      const rawRows = db.prepare(sql).all(MAX_ROWS) as Record<string, unknown>[];

      const mappedRows = rawRows.map((raw) => {
        const obj: Record<string, unknown> = {};
        for (const item of sqlKeyToOutputKey) {
          obj[item.outKey] = raw[item.sqlAlias] ?? null;
        }
        for (const m of orderedJoinedMetas) {
          const calcInfo = calcByTable.get(m.name);
          if (!calcInfo) continue;
          const pkRaw = raw[calcInfo.pkAlias];
          const matched =
            pkRaw !== null && pkRaw !== undefined ? calcInfo.byPk.get(String(pkRaw)) : undefined;
          for (const cc of calcInfo.calcColumns) {
            obj[`${m.name}.${cc.meta.column_name}`] = matched
              ? (matched[cc.meta.column_name] ?? null)
              : null;
          }
        }
        return obj;
      });

      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${quoteIdent(baseMeta.name)} AS t0 ${joinClauses.join(' ')}`
        )
        .get() as { total: number };

      res.json({
        mode,
        columns: outputColumns,
        rows: mappedRows,
        totalSourceRows: countRow.total,
        truncated: countRow.total > mappedRows.length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo generar el conjunto de datos.';
      res.status(400).json({ error: msg });
    }
  }
);

interface SavedReportDbRow {
  id: number;
  user_id: number;
  name: string;
  config_json: string;
  created_at: string;
  updated_at: string;
}

const ALLOWED_REPORT_MODES = new Set(['single', 'union', 'join']);
const ALLOWED_REPORT_CHART_TYPES = new Set(['bar', 'horizontal_bar', 'pie', 'donut', 'line']);
const ALLOWED_REPORT_AGGS = new Set(['count', 'sum', 'avg', 'min', 'max', 'distinct']);
const ALLOWED_REPORT_SHOW_AS = new Set(['normal', 'pct_total', 'pct_row', 'pct_col']);

function sanitizeSavedReportConfig(raw: unknown): {
  ok: true;
  config: {
    sheets: unknown[];
    activeSheetId: string;
    viewMode: 'single' | 'all';
  };
} | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Configuración de reporte inválida.' };
  }
  const obj = raw as Record<string, unknown>;
  const rawSheets = Array.isArray(obj.sheets) ? obj.sheets : [];
  if (rawSheets.length === 0 || rawSheets.length > 12) {
    return { ok: false, error: 'El reporte debe incluir entre 1 y 12 tablas dinámicas.' };
  }

  const normalizedSheets: Record<string, unknown>[] = [];
  for (let i = 0; i < rawSheets.length; i++) {
    const s = rawSheets[i];
    if (!s || typeof s !== 'object') continue;
    const sheet = s as Record<string, unknown>;
    const id = String(sheet.id ?? `sheet_${i + 1}`).trim().slice(0, 60) || `sheet_${i + 1}`;
    const title = String(sheet.title ?? `Tabla Dinámica ${i + 1}`).trim().slice(0, 100) || `Tabla Dinámica ${i + 1}`;
    const tables = Array.isArray(sheet.tables)
      ? sheet.tables.map((t) => String(t ?? '').trim()).filter((t) => isValidIdentifier(t)).slice(0, 6)
      : [];
    const mode = ALLOWED_REPORT_MODES.has(String(sheet.mode ?? 'single'))
      ? String(sheet.mode)
      : 'single';

    const joins = Array.isArray(sheet.joins)
      ? sheet.joins.slice(0, 6).map((j) => {
          const jr = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
          return {
            table: String(jr.table ?? '').trim().slice(0, 64),
            leftTable: String(jr.leftTable ?? '').trim().slice(0, 64),
            leftColumn: String(jr.leftColumn ?? '').trim().slice(0, 64),
            rightColumn: String(jr.rightColumn ?? '').trim().slice(0, 64),
            joinKind: jr.joinKind === 'inner' ? 'inner' : 'left',
          };
        })
      : [];

    const rowFields = Array.isArray(sheet.rowFields)
      ? sheet.rowFields.map((r) => String(r ?? '').trim().slice(0, 128)).filter(Boolean).slice(0, 3)
      : [];
    const colField = String(sheet.colField ?? '').trim().slice(0, 128);

    const valueFields = Array.isArray(sheet.valueFields)
      ? sheet.valueFields.slice(0, 10).map((vf, idx) => {
          const v = (vf && typeof vf === 'object' ? vf : {}) as Record<string, unknown>;
          const agg = ALLOWED_REPORT_AGGS.has(String(v.agg ?? 'count')) ? String(v.agg) : 'count';
          const showAs = ALLOWED_REPORT_SHOW_AS.has(String(v.showAs ?? 'normal'))
            ? String(v.showAs)
            : 'normal';
          return {
            id: String(v.id ?? `val_${idx + 1}`).trim().slice(0, 60) || `val_${idx + 1}`,
            field: String(v.field ?? 'id').trim().slice(0, 128) || 'id',
            agg,
            showAs,
          };
        })
      : [];

    const filters = Array.isArray(sheet.filters)
      ? sheet.filters.slice(0, 15).map((f) => {
          const fr = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
          return {
            field: String(fr.field ?? '').trim().slice(0, 128),
            selectedValues: Array.isArray(fr.selectedValues)
              ? fr.selectedValues.slice(0, 200).map((val) => String(val ?? ''))
              : [],
          };
        }).filter((f) => f.field !== '')
      : [];

    const sortByObj = (sheet.sortBy && typeof sheet.sortBy === 'object'
      ? sheet.sortBy
      : {}) as Record<string, unknown>;
    const sortBy = {
      target: String(sortByObj.target ?? 'label').slice(0, 128),
      dir: sortByObj.dir === 'asc' ? 'asc' : 'desc',
    };

    const chartType = ALLOWED_REPORT_CHART_TYPES.has(String(sheet.chartType ?? 'bar'))
      ? String(sheet.chartType)
      : 'bar';

    let chartConfig: Record<string, unknown> | undefined;
    if (sheet.chartConfig && typeof sheet.chartConfig === 'object') {
      const cc = sheet.chartConfig as Record<string, unknown>;
      const directAgg = ALLOWED_REPORT_AGGS.has(String(cc.directAgg ?? 'count'))
        ? String(cc.directAgg)
        : 'count';
      const sortOrder =
        cc.sortOrder === 'asc' || cc.sortOrder === 'alpha' ? String(cc.sortOrder) : 'desc';
      const topLimitRaw = Math.trunc(Number(cc.topLimit ?? 10));
      chartConfig = {
        categorySource: String(cc.categorySource ?? '__pivot__').slice(0, 128),
        selectedMetricId: String(cc.selectedMetricId ?? '__auto__').slice(0, 128),
        directAgg,
        directValueCol: String(cc.directValueCol ?? '').slice(0, 128),
        sortOrder,
        topLimit: Number.isFinite(topLimitRaw) && topLimitRaw >= 0 && topLimitRaw <= 100 ? topLimitRaw : 10,
      };
    }

    const topLimitNum = Math.trunc(Number(sheet.topLimit ?? 0));
    normalizedSheets.push({
      id,
      title,
      tables,
      mode,
      joins,
      rowFields,
      colField,
      valueFields,
      filters,
      search: String(sheet.search ?? '').slice(0, 200),
      showSubtotals: sheet.showSubtotals !== false,
      showRowTotals: sheet.showRowTotals !== false,
      showColTotals: sheet.showColTotals !== false,
      sortBy,
      topLimit: Number.isFinite(topLimitNum) && topLimitNum >= 0 && topLimitNum <= 500 ? topLimitNum : 0,
      showChart: sheet.showChart !== false,
      chartType,
      ...(chartConfig ? { chartConfig } : {}),
    });
  }

  if (normalizedSheets.length === 0) {
    return { ok: false, error: 'El reporte debe incluir al menos una hoja válida.' };
  }

  const activeSheetId = String(obj.activeSheetId ?? normalizedSheets[0].id ?? '').slice(0, 60);
  const viewMode = obj.viewMode === 'all' ? 'all' : 'single';

  return {
    ok: true,
    config: {
      sheets: normalizedSheets,
      activeSheetId,
      viewMode,
    },
  };
}

function serializeSavedReportRow(row: SavedReportDbRow) {
  let parsedConfig: unknown = { sheets: [], activeSheetId: '', viewMode: 'single' };
  try {
    parsedConfig = JSON.parse(row.config_json);
  } catch {
    parsedConfig = { sheets: [], activeSheetId: '', viewMode: 'single' };
  }
  return {
    id: row.id,
    name: row.name,
    config: parsedConfig,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

app.get(
  '/api/reports/saved',
  requireAuth,
  requirePermission('db.read'),
  requireSection('reports'),
  (req: AuthedRequest, res) => {
    const rows = db
      .prepare(
        'SELECT id, user_id, name, config_json, created_at, updated_at FROM saved_reports WHERE user_id = ? ORDER BY updated_at DESC, id DESC'
      )
      .all(req.user!.id) as unknown as SavedReportDbRow[];

    res.json({
      reports: rows.map(serializeSavedReportRow),
    });
  }
);

app.post(
  '/api/reports/saved',
  requireAuth,
  requirePermission('db.read'),
  requireSection('reports'),
  (req: AuthedRequest, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (name.length < 2 || name.length > 100) {
      res.status(422).json({ error: 'El nombre del reporte debe tener entre 2 y 100 caracteres.' });
      return;
    }

    const checked = sanitizeSavedReportConfig(req.body?.config);
    if (!checked.ok) {
      res.status(422).json({ error: checked.error });
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO saved_reports (user_id, name, config_json) VALUES (?, ?, ?)`
      )
      .run(req.user!.id, name, JSON.stringify(checked.config));

    const created = db
      .prepare('SELECT id, user_id, name, config_json, created_at, updated_at FROM saved_reports WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as SavedReportDbRow;

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'report.save',
      name,
      `${checked.config.sheets.length} hoja(s)`
    );

    res.status(201).json({ report: serializeSavedReportRow(created) });
  }
);

app.put(
  '/api/reports/saved/:id',
  requireAuth,
  requirePermission('db.read'),
  requireSection('reports'),
  (req: AuthedRequest, res) => {
    const reportId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(reportId) || reportId < 1) {
      res.status(422).json({ error: 'ID de reporte inválido.' });
      return;
    }

    const existing = db
      .prepare(
        'SELECT id, user_id, name, config_json, created_at, updated_at FROM saved_reports WHERE id = ? AND user_id = ? LIMIT 1'
      )
      .get(reportId, req.user!.id) as unknown as SavedReportDbRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Reporte guardado no encontrado.' });
      return;
    }

    const name =
      req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    if (name.length < 2 || name.length > 100) {
      res.status(422).json({ error: 'El nombre del reporte debe tener entre 2 y 100 caracteres.' });
      return;
    }

    let nextConfigJson = existing.config_json;
    let sheetsCount = 1;
    if (req.body?.config !== undefined) {
      const checked = sanitizeSavedReportConfig(req.body.config);
      if (!checked.ok) {
        res.status(422).json({ error: checked.error });
        return;
      }
      nextConfigJson = JSON.stringify(checked.config);
      sheetsCount = checked.config.sheets.length;
    }

    db.prepare(
      `UPDATE saved_reports SET name = ?, config_json = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`
    ).run(name, nextConfigJson, reportId, req.user!.id);

    const updated = db
      .prepare('SELECT id, user_id, name, config_json, created_at, updated_at FROM saved_reports WHERE id = ?')
      .get(reportId) as unknown as SavedReportDbRow;

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'report.update',
      name,
      `ID ${reportId} · ${sheetsCount} hoja(s)`
    );

    res.json({ report: serializeSavedReportRow(updated) });
  }
);

app.delete(
  '/api/reports/saved/:id',
  requireAuth,
  requirePermission('db.read'),
  requireSection('reports'),
  (req: AuthedRequest, res) => {
    const reportId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(reportId) || reportId < 1) {
      res.status(422).json({ error: 'ID de reporte inválido.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, name FROM saved_reports WHERE id = ? AND user_id = ? LIMIT 1')
      .get(reportId, req.user!.id) as { id: number; name: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Reporte guardado no encontrado.' });
      return;
    }

    db.prepare('DELETE FROM saved_reports WHERE id = ? AND user_id = ?').run(reportId, req.user!.id);

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'report.delete',
      existing.name,
      `ID ${reportId}`
    );

    res.json({ ok: true });
  }
);

// ==================== LLAMADA RECLAMACIONES (FORMULARIOS Y RESPUESTAS) ====================

const VALID_CLAIM_FIELD_TYPES = new Set([
  'text',
  'textarea',
  'number',
  'email',
  'phone',
  'date',
  'select',
  'radio',
  'multiselect',
  'checkbox',
]);
const RESERVED_CLAIM_COLUMN_KEYS = new Set([
  'id',
  'folio',
  'canal_respuesta',
  'fecha_respuesta',
]);
const PUBLIC_CLAIM_TOKEN_RE = /^[A-Za-z0-9_-]{12,64}$/;

interface ClaimFormFieldInput {
  id: string;
  key: string;
  label: string;
  type:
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
  required: boolean;
  placeholder?: string;
  options?: string[];
}

interface ClaimFormDbRow {
  id: number;
  public_token: string;
  title: string;
  description: string;
  fields_json: string;
  status: 'active' | 'closed';
  linked_table_name: string | null;
  linked_column_map_json: string | null;
  created_by: number | null;
  creator_name: string | null;
  created_at: string;
  updated_at: string;
}

interface ClaimResponseDbRow {
  id: number;
  form_id: number;
  folio: string;
  channel: 'web' | 'email' | 'whatsapp' | 'llamada';
  respondent_label: string;
  answers_json: string;
  synced_to_table_at: string | null;
  created_at: string;
}

function normalizeClaimColumnKey(raw: string, fallbackIdx: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  let candidate = cleaned || `campo_${fallbackIdx + 1}`;
  if (!/^[a-z_]/.test(candidate)) {
    candidate = `c_${candidate}`.slice(0, 48);
  }
  if (RESERVED_CLAIM_COLUMN_KEYS.has(candidate)) {
    candidate = `${candidate}_campo`.slice(0, 48);
  }
  return candidate;
}

function sanitizeClaimFields(
  rawFields: unknown
): { ok: true; fields: ClaimFormFieldInput[] } | { ok: false; error: string } {
  if (!Array.isArray(rawFields) || rawFields.length === 0 || rawFields.length > 30) {
    return { ok: false, error: 'El formulario debe tener entre 1 y 30 campos.' };
  }

  const seenKeys = new Set<string>();
  const fields: ClaimFormFieldInput[] = [];

  for (let i = 0; i < rawFields.length; i++) {
    const item = rawFields[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Uno de los campos del formulario no es válido.' };
    }

    const label = String(item.label ?? '').trim().slice(0, 100);
    if (!label) {
      return { ok: false, error: `El campo #${i + 1} requiere una etiqueta visible.` };
    }

    const typeRaw = String(item.type ?? 'text').trim();
    if (!VALID_CLAIM_FIELD_TYPES.has(typeRaw)) {
      return { ok: false, error: `Tipo de campo no soportado: ${typeRaw}` };
    }
    const type = typeRaw as ClaimFormFieldInput['type'];

    const baseKey = normalizeClaimColumnKey(String(item.key ?? label), i);
    let uniqueKey = baseKey;
    let suffix = 2;
    while (seenKeys.has(uniqueKey) || RESERVED_CLAIM_COLUMN_KEYS.has(uniqueKey)) {
      uniqueKey = `${baseKey.slice(0, 44)}_${suffix++}`;
    }
    if (!isValidIdentifier(uniqueKey)) {
      return { ok: false, error: `Clave de campo inválida: ${uniqueKey}` };
    }
    seenKeys.add(uniqueKey);

    const fieldId =
      String(item.id ?? '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 40) || `fld_${i + 1}`;
    const required = Boolean(item.required);
    const placeholder = String(item.placeholder ?? '').trim().slice(0, 160);

    let options: string[] | undefined;
    if (type === 'select' || type === 'radio' || type === 'multiselect') {
      const rawOpts = Array.isArray(item.options) ? item.options : [];
      const cleanedOpts = Array.from(
        new Set(
          rawOpts
            .map((o) => String(o ?? '').trim().slice(0, 100))
            .filter((o) => o.length > 0)
        )
      ).slice(0, 40);
      if (cleanedOpts.length === 0) {
        return {
          ok: false,
          error: `La pregunta de opciones «${label}» debe incluir al menos una opción.`,
        };
      }
      options = cleanedOpts;
    }

    fields.push({
      id: fieldId,
      key: uniqueKey,
      label,
      type,
      required,
      ...(placeholder ? { placeholder } : {}),
      ...(options ? { options } : {}),
    });
  }

  return { ok: true, fields };
}

function validateClaimAnswers(
  fields: ClaimFormFieldInput[],
  rawAnswers: unknown
):
  | {
      ok: true;
      answers: Record<string, string | number | boolean | string[] | null>;
      respondentLabel: string;
    }
  | { ok: false; error: string } {
  if (!rawAnswers || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers)) {
    return { ok: false, error: 'Las respuestas del formulario no tienen un formato válido.' };
  }
  const input = rawAnswers as Record<string, unknown>;
  const normalized: Record<string, string | number | boolean | string[] | null> = {};
  let respondentLabel = '';

  for (const field of fields) {
    const rawVal = input[field.key];

    if (field.type === 'checkbox') {
      const boolVal =
        rawVal === true ||
        rawVal === 1 ||
        rawVal === '1' ||
        rawVal === 'true' ||
        rawVal === 'si' ||
        rawVal === 'Sí';
      if (field.required && !boolVal) {
        return { ok: false, error: `Debes marcar el campo obligatorio «${field.label}».` };
      }
      normalized[field.key] = boolVal;
      continue;
    }

    if (field.type === 'multiselect') {
      const rawList = Array.isArray(rawVal)
        ? rawVal
        : typeof rawVal === 'string' && rawVal.trim()
          ? [rawVal]
          : [];
      const allowedSet = new Set(field.options ?? []);
      const cleaned = Array.from(
        new Set(
          rawList
            .map((v) => String(v ?? '').trim())
            .filter((v) => v.length > 0)
        )
      );
      for (const item of cleaned) {
        if (field.options && !allowedSet.has(item)) {
          return {
            ok: false,
            error: `La opción «${item}» no es válida para «${field.label}».`,
          };
        }
      }
      if (field.required && cleaned.length === 0) {
        return {
          ok: false,
          error: `Selecciona al menos una opción en «${field.label}».`,
        };
      }
      normalized[field.key] = cleaned.length > 0 ? cleaned : null;
      continue;
    }

    const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
    if (field.required && !strVal) {
      return { ok: false, error: `El campo «${field.label}» es obligatorio.` };
    }

    if (!strVal) {
      normalized[field.key] = null;
      continue;
    }

    if (strVal.length > 2000) {
      return {
        ok: false,
        error: `El campo «${field.label}» excede el máximo de 2000 caracteres.`,
      };
    }

    if (field.type === 'number') {
      const parsed = Number(strVal.replace(',', '.'));
      if (!Number.isFinite(parsed)) {
        return { ok: false, error: `El campo «${field.label}» debe ser un número válido.` };
      }
      normalized[field.key] = parsed;
    } else if (field.type === 'email') {
      if (!EMAIL_RE.test(strVal) || strVal.length > 160) {
        return {
          ok: false,
          error: `Ingresa un correo electrónico válido en «${field.label}».`,
        };
      }
      normalized[field.key] = strVal.toLowerCase();
      if (!respondentLabel) respondentLabel = strVal.toLowerCase();
    } else if (field.type === 'select' || field.type === 'radio') {
      if (field.options && !field.options.includes(strVal)) {
        return {
          ok: false,
          error: `Selecciona una opción válida para «${field.label}».`,
        };
      }
      normalized[field.key] = strVal;
    } else {
      normalized[field.key] = strVal;
      if (!respondentLabel && (field.type === 'text' || field.type === 'phone')) {
        respondentLabel = strVal.slice(0, 80);
      }
    }
  }

  return { ok: true, answers: normalized, respondentLabel };
}

function serializeClaimForm(row: ClaimFormDbRow, existingTablesSet: Set<string>) {
  let fields: ClaimFormFieldInput[] = [];
  try {
    const parsed = JSON.parse(row.fields_json);
    if (Array.isArray(parsed)) fields = parsed;
  } catch {
    fields = [];
  }

  let linkedColumnMap: unknown[] = [];
  if (row.linked_column_map_json) {
    try {
      const parsed = JSON.parse(row.linked_column_map_json);
      if (Array.isArray(parsed)) linkedColumnMap = parsed;
    } catch {
      linkedColumnMap = [];
    }
  }

  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN synced_to_table_at IS NULL THEN 1 ELSE 0 END) AS unsynced
       FROM claim_form_responses
       WHERE form_id = ?`
    )
    .get(row.id) as { total: number; unsynced: number | null };

  const linkedExists = Boolean(
    row.linked_table_name && existingTablesSet.has(row.linked_table_name.toLowerCase())
  );

  return {
    id: row.id,
    public_token: row.public_token,
    title: row.title,
    description: row.description,
    fields,
    status: row.status,
    linked_table_name: row.linked_table_name ?? null,
    linked_table_exists: linkedExists,
    linked_column_map: linkedColumnMap,
    responses_count: Number(stats?.total ?? 0),
    unsynced_count: Number(stats?.unsynced ?? 0),
    created_by: row.created_by ?? null,
    creator_name: row.creator_name ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function serializeClaimResponse(row: ClaimResponseDbRow) {
  let answers: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.answers_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      answers = parsed as Record<string, unknown>;
    }
  } catch {
    answers = {};
  }
  return {
    id: row.id,
    form_id: row.form_id,
    folio: row.folio,
    channel: row.channel,
    respondent_label: row.respondent_label,
    answers,
    synced_to_table_at: row.synced_to_table_at,
    created_at: row.created_at,
  };
}

// Public endpoints for external respondents via Email or WhatsApp link
app.get('/api/claims/public/:token', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(`claims-pub-get:${ip}`, 60, 60_000)) {
    res.status(429).json({ error: 'Demasiadas solicitudes. Intenta de nuevo en unos momentos.' });
    return;
  }

  const publicToken = String(req.params.token ?? '').trim();
  if (!PUBLIC_CLAIM_TOKEN_RE.test(publicToken)) {
    res.status(404).json({ error: 'Formulario de reclamación no encontrado.' });
    return;
  }

  const row = db
    .prepare(
      'SELECT title, description, fields_json, status FROM claim_forms WHERE public_token = ? LIMIT 1'
    )
    .get(publicToken) as
    | { title: string; description: string; fields_json: string; status: 'active' | 'closed' }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'El formulario solicitado no existe o fue eliminado.' });
    return;
  }

  let fields: ClaimFormFieldInput[] = [];
  try {
    const parsed = JSON.parse(row.fields_json);
    if (Array.isArray(parsed)) fields = parsed;
  } catch {
    fields = [];
  }

  res.json({
    form: {
      title: row.title,
      description: row.description,
      status: row.status,
      fields,
    },
  });
});

app.post('/api/claims/public/:token/submit', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(`claims-pub-post:${ip}`, 20, 60_000)) {
    res.status(429).json({
      error: 'Has enviado demasiadas respuestas seguidas. Espera un minuto antes de reintentar.',
    });
    return;
  }

  const publicToken = String(req.params.token ?? '').trim();
  if (!PUBLIC_CLAIM_TOKEN_RE.test(publicToken)) {
    res.status(404).json({ error: 'Formulario de reclamación no encontrado.' });
    return;
  }

  const formRow = db
    .prepare('SELECT id, title, fields_json, status FROM claim_forms WHERE public_token = ? LIMIT 1')
    .get(publicToken) as
    | { id: number; title: string; fields_json: string; status: 'active' | 'closed' }
    | undefined;

  if (!formRow) {
    res.status(404).json({ error: 'El formulario solicitado no existe o fue eliminado.' });
    return;
  }

  if (formRow.status !== 'active') {
    res.status(410).json({
      error: 'Este formulario ya no admite nuevas respuestas en este momento.',
    });
    return;
  }

  let fields: ClaimFormFieldInput[] = [];
  try {
    const parsed = JSON.parse(formRow.fields_json);
    if (Array.isArray(parsed)) fields = parsed;
  } catch {
    fields = [];
  }

  const validated = validateClaimAnswers(fields, req.body?.answers);
  if (!validated.ok) {
    res.status(422).json({ error: validated.error });
    return;
  }

  const rawCh = String(req.body?.channel ?? 'web').trim().toLowerCase();
  const channel: 'web' | 'email' | 'whatsapp' =
    rawCh === 'email' ? 'email' : rawCh === 'whatsapp' ? 'whatsapp' : 'web';

  db.exec('BEGIN');
  try {
    const info = db
      .prepare(
        `INSERT INTO claim_form_responses (form_id, folio, channel, respondent_label, answers_json)
         VALUES (?, '', ?, ?, ?)`
      )
      .run(
        formRow.id,
        channel,
        validated.respondentLabel,
        JSON.stringify(validated.answers)
      );
    const respId = Number(info.lastInsertRowid);
    const folio = `REC-${String(respId).padStart(5, '0')}`;
    db.prepare('UPDATE claim_form_responses SET folio = ? WHERE id = ?').run(folio, respId);
    db.exec('COMMIT');

    const created = db
      .prepare('SELECT created_at FROM claim_form_responses WHERE id = ? LIMIT 1')
      .get(respId) as { created_at: string } | undefined;

    logAudit(
      null,
      validated.respondentLabel || 'externo',
      'claims.response.public',
      `${formRow.title} (${folio})`,
      `Canal: ${channel}`
    );

    res.status(201).json({
      ok: true,
      folio,
      created_at: created?.created_at ?? new Date().toISOString(),
    });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({
      error: err instanceof Error ? err.message : 'No se pudo registrar tu respuesta.',
    });
  }
});

// Authenticated management endpoints for Llamada reclamaciones
app.get(
  '/api/claims/forms',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (_req: AuthedRequest, res) => {
    const existingTablesSet = new Set(
      getApplicationTables().map((t) => t.name.toLowerCase())
    );
    const rows = db
      .prepare(
        `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                u.full_name AS creator_name, cf.created_at, cf.updated_at
         FROM claim_forms cf
         LEFT JOIN users u ON u.id = cf.created_by
         ORDER BY cf.updated_at DESC, cf.id DESC`
      )
      .all() as unknown as ClaimFormDbRow[];

    res.json({
      forms: rows.map((r) => serializeClaimForm(r, existingTablesSet)),
    });
  }
);

app.post(
  '/api/claims/forms',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const title = String(req.body?.title ?? '').trim().slice(0, 120);
    if (title.length < 2) {
      res.status(422).json({ error: 'El título del formulario debe tener al menos 2 caracteres.' });
      return;
    }

    const description = String(req.body?.description ?? '').trim().slice(0, 600);
    const status = req.body?.status === 'closed' ? 'closed' : 'active';
    const fieldsCheck = sanitizeClaimFields(req.body?.fields);
    if (!fieldsCheck.ok) {
      res.status(422).json({ error: fieldsCheck.error });
      return;
    }

    const publicToken = crypto.randomBytes(18).toString('base64url');
    const info = db
      .prepare(
        `INSERT INTO claim_forms (public_token, title, description, fields_json, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        publicToken,
        title,
        description,
        JSON.stringify(fieldsCheck.fields),
        status,
        req.user!.id
      );

    const formId = Number(info.lastInsertRowid);
    const created = db
      .prepare(
        `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                u.full_name AS creator_name, cf.created_at, cf.updated_at
         FROM claim_forms cf
         LEFT JOIN users u ON u.id = cf.created_by
         WHERE cf.id = ? LIMIT 1`
      )
      .get(formId) as unknown as ClaimFormDbRow;

    const existingTablesSet = new Set(
      getApplicationTables().map((t) => t.name.toLowerCase())
    );

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'claims.form.create',
      title,
      `${fieldsCheck.fields.length} campo(s)`
    );

    res.status(201).json({ form: serializeClaimForm(created, existingTablesSet) });
  }
);

app.put(
  '/api/claims/forms/:id',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, title FROM claim_forms WHERE id = ? LIMIT 1')
      .get(formId) as { id: number; title: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    const title = String(req.body?.title ?? '').trim().slice(0, 120);
    if (title.length < 2) {
      res.status(422).json({ error: 'El título del formulario debe tener al menos 2 caracteres.' });
      return;
    }
    const description = String(req.body?.description ?? '').trim().slice(0, 600);
    const status = req.body?.status === 'closed' ? 'closed' : 'active';
    const fieldsCheck = sanitizeClaimFields(req.body?.fields);
    if (!fieldsCheck.ok) {
      res.status(422).json({ error: fieldsCheck.error });
      return;
    }

    db.prepare(
      `UPDATE claim_forms
       SET title = ?, description = ?, fields_json = ?, status = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(title, description, JSON.stringify(fieldsCheck.fields), status, formId);

    const updated = db
      .prepare(
        `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                u.full_name AS creator_name, cf.created_at, cf.updated_at
         FROM claim_forms cf
         LEFT JOIN users u ON u.id = cf.created_by
         WHERE cf.id = ? LIMIT 1`
      )
      .get(formId) as unknown as ClaimFormDbRow;

    const existingTablesSet = new Set(
      getApplicationTables().map((t) => t.name.toLowerCase())
    );

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'claims.form.update',
      title,
      `ID ${formId} · ${fieldsCheck.fields.length} campo(s) · ${status}`
    );

    res.json({ form: serializeClaimForm(updated, existingTablesSet) });
  }
);

app.delete(
  '/api/claims/forms/:id',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, title FROM claim_forms WHERE id = ? LIMIT 1')
      .get(formId) as { id: number; title: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    db.prepare('DELETE FROM claim_forms WHERE id = ?').run(formId);

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'claims.form.delete',
      existing.title,
      `ID ${formId}`
    );

    res.json({ ok: true });
  }
);

app.get(
  '/api/claims/forms/:id/responses',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const formRow = db
      .prepare('SELECT id FROM claim_forms WHERE id = ? LIMIT 1')
      .get(formId) as { id: number } | undefined;
    if (!formRow) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT id, form_id, folio, channel, respondent_label, answers_json, synced_to_table_at, created_at
         FROM claim_form_responses
         WHERE form_id = ?
         ORDER BY id DESC
         LIMIT 2000`
      )
      .all(formId) as unknown as ClaimResponseDbRow[];

    res.json({
      responses: rows.map(serializeClaimResponse),
    });
  }
);

app.post(
  '/api/claims/forms/:id/responses',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const formRow = db
      .prepare('SELECT id, title, fields_json FROM claim_forms WHERE id = ? LIMIT 1')
      .get(formId) as { id: number; title: string; fields_json: string } | undefined;
    if (!formRow) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    let fields: ClaimFormFieldInput[] = [];
    try {
      const parsed = JSON.parse(formRow.fields_json);
      if (Array.isArray(parsed)) fields = parsed;
    } catch {
      fields = [];
    }

    const validated = validateClaimAnswers(fields, req.body?.answers);
    if (!validated.ok) {
      res.status(422).json({ error: validated.error });
      return;
    }

    const rawCh = String(req.body?.channel ?? 'llamada').trim().toLowerCase();
    const channel: 'llamada' | 'web' | 'email' | 'whatsapp' =
      rawCh === 'email'
        ? 'email'
        : rawCh === 'whatsapp'
          ? 'whatsapp'
          : rawCh === 'web'
            ? 'web'
            : 'llamada';

    db.exec('BEGIN');
    try {
      const info = db
        .prepare(
          `INSERT INTO claim_form_responses (form_id, folio, channel, respondent_label, answers_json)
           VALUES (?, '', ?, ?, ?)`
        )
        .run(
          formId,
          channel,
          validated.respondentLabel,
          JSON.stringify(validated.answers)
        );
      const respId = Number(info.lastInsertRowid);
      const folio = `REC-${String(respId).padStart(5, '0')}`;
      db.prepare('UPDATE claim_form_responses SET folio = ? WHERE id = ?').run(folio, respId);
      db.exec('COMMIT');

      const created = db
        .prepare(
          `SELECT id, form_id, folio, channel, respondent_label, answers_json, synced_to_table_at, created_at
           FROM claim_form_responses WHERE id = ? LIMIT 1`
        )
        .get(respId) as unknown as ClaimResponseDbRow;

      logAudit(
        req.user!.id,
        getUserDisplayIdentifier(req.user!),
        'claims.response.manual',
        `${formRow.title} (${folio})`,
        `Canal: ${channel}`
      );

      res.status(201).json({ response: serializeClaimResponse(created) });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar la respuesta.',
      });
    }
  }
);

app.delete(
  '/api/claims/forms/:id/responses/:responseId',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    const responseId = Number.parseInt(String(req.params.responseId), 10);
    if (!Number.isFinite(formId) || formId < 1 || !Number.isFinite(responseId) || responseId < 1) {
      res.status(422).json({ error: 'Identificador inválido.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, folio FROM claim_form_responses WHERE id = ? AND form_id = ? LIMIT 1')
      .get(responseId, formId) as { id: number; folio: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Respuesta no encontrada.' });
      return;
    }

    db.prepare('DELETE FROM claim_form_responses WHERE id = ? AND form_id = ?').run(
      responseId,
      formId
    );

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'claims.response.delete',
      existing.folio,
      `Formulario ID ${formId}`
    );

    res.json({ ok: true });
  }
);

app.post(
  '/api/claims/forms/:id/create-table',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  requirePermission('db.schema'),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const formRow = db
      .prepare(
        `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                u.full_name AS creator_name, cf.created_at, cf.updated_at
         FROM claim_forms cf
         LEFT JOIN users u ON u.id = cf.created_by
         WHERE cf.id = ? LIMIT 1`
      )
      .get(formId) as unknown as ClaimFormDbRow | undefined;

    if (!formRow) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    const tableName = String(req.body?.tableName ?? '').trim();
    if (!isValidIdentifier(tableName) || INTERNAL_TABLES.has(tableName.toLowerCase())) {
      res.status(422).json({
        error: 'Nombre de tabla inválido o reservado (usa solo letras, números y guion bajo).',
      });
      return;
    }

    const existingTables = getApplicationTables();
    if (existingTables.some((t) => t.name.toLowerCase() === tableName.toLowerCase())) {
      res.status(409).json({ error: `Ya existe una tabla llamada «${tableName}».` });
      return;
    }

    const rawColumns = Array.isArray(req.body?.columns) ? req.body.columns : [];
    const includeMetadata = req.body?.includeMetadata !== false;
    if (rawColumns.length === 0 || rawColumns.length > 50) {
      res.status(422).json({ error: 'Define entre 1 y 50 columnas para crear la tabla.' });
      return;
    }

    const seenCols = new Set<string>(['id']);
    const colDefs: string[] = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT'];
    const columnMap: {
      sourceFieldKey: string;
      columnName: string;
      type: 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';
    }[] = [];

    if (includeMetadata) {
      for (const [metaCol, metaSqlType] of [
        ['folio', 'TEXT'],
        ['canal_respuesta', 'TEXT'],
        ['fecha_respuesta', 'TEXT'],
      ] as const) {
        seenCols.add(metaCol);
        colDefs.push(`${quoteIdent(metaCol)} ${metaSqlType}`);
      }
    }

    for (const item of rawColumns) {
      const sourceFieldKey = String(item?.sourceFieldKey ?? '').trim();
      const columnName = String(item?.columnName ?? '').trim();
      const colType = String(item?.type ?? 'TEXT').toUpperCase();

      if (!sourceFieldKey || !isValidIdentifier(columnName)) {
        res.status(422).json({
          error: `Nombre de columna inválido: ${columnName || sourceFieldKey}`,
        });
        return;
      }
      if (seenCols.has(columnName.toLowerCase())) {
        res.status(422).json({ error: `Nombre de columna duplicado o reservado: ${columnName}` });
        return;
      }
      if (!ALLOWED_COLUMN_TYPES.has(colType)) {
        res.status(422).json({ error: `Tipo de dato no soportado: ${colType}` });
        return;
      }

      seenCols.add(columnName.toLowerCase());
      const typedCol = colType as 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';
      columnMap.push({ sourceFieldKey, columnName, type: typedCol });
      const sqlType =
        typedCol === 'BOOLEAN' ? 'INTEGER' : typedCol === 'DATETIME' ? 'TEXT' : typedCol;
      colDefs.push(`${quoteIdent(columnName)} ${sqlType}`);
    }

    const selectedIdsRaw = Array.isArray(req.body?.responseIds) ? req.body.responseIds : null;
    const selectedIdSet = selectedIdsRaw
      ? new Set(
          selectedIdsRaw
            .map((v: unknown) => Number.parseInt(String(v), 10))
            .filter((n: number) => Number.isFinite(n) && n > 0)
        )
      : null;

    const allResponses = db
      .prepare(
        `SELECT id, form_id, folio, channel, respondent_label, answers_json, synced_to_table_at, created_at
         FROM claim_form_responses
         WHERE form_id = ?
         ORDER BY id ASC`
      )
      .all(formId) as unknown as ClaimResponseDbRow[];

    const responsesToInsert = selectedIdSet
      ? allResponses.filter((r) => selectedIdSet.has(r.id))
      : allResponses;

    const insertColNames = [
      ...(includeMetadata ? ['folio', 'canal_respuesta', 'fecha_respuesta'] : []),
      ...columnMap.map((c) => c.columnName),
    ];

    db.exec('BEGIN');
    try {
      db.exec(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs.join(', ')})`);

      let insertedCount = 0;
      if (responsesToInsert.length > 0) {
        const quotedCols = insertColNames.map(quoteIdent).join(', ');
        const placeholders = insertColNames.map(() => '?').join(', ');
        const insertStmt = db.prepare(
          `INSERT INTO ${quoteIdent(tableName)} (${quotedCols}) VALUES (${placeholders})`
        );
        const markSyncedStmt = db.prepare(
          `UPDATE claim_form_responses SET synced_to_table_at = datetime('now') WHERE id = ?`
        );

        for (const resp of responsesToInsert) {
          let parsedAnswers: Record<string, unknown> = {};
          try {
            const p = JSON.parse(resp.answers_json);
            if (p && typeof p === 'object' && !Array.isArray(p)) {
              parsedAnswers = p as Record<string, unknown>;
            }
          } catch {
            parsedAnswers = {};
          }

          const values: (string | number | null)[] = [];
          if (includeMetadata) {
            values.push(resp.folio, resp.channel, resp.created_at);
          }

          for (const mapping of columnMap) {
            const rawVal = parsedAnswers[mapping.sourceFieldKey];
            const normalizedRaw = Array.isArray(rawVal)
              ? rawVal.map((item) => String(item ?? '').trim()).filter(Boolean).join(', ')
              : rawVal;
            if (normalizedRaw === undefined || normalizedRaw === null || normalizedRaw === '') {
              values.push(null);
            } else if (mapping.type === 'BOOLEAN') {
              values.push(
                normalizedRaw === true ||
                  normalizedRaw === 1 ||
                  normalizedRaw === 'true' ||
                  normalizedRaw === '1'
                  ? 1
                  : 0
              );
            } else if (mapping.type === 'INTEGER') {
              const n = Array.isArray(rawVal)
                ? rawVal.length
                : Number.parseInt(String(normalizedRaw), 10);
              values.push(Number.isFinite(n) ? n : null);
            } else if (mapping.type === 'REAL') {
              const n = Number(String(normalizedRaw).replace(',', '.'));
              values.push(Number.isFinite(n) ? n : null);
            } else {
              values.push(String(normalizedRaw));
            }
          }

          insertStmt.run(...values);
          markSyncedStmt.run(resp.id);
          insertedCount++;
        }
      }

      db.prepare(
        `UPDATE claim_forms
         SET linked_table_name = ?, linked_column_map_json = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(tableName, JSON.stringify(columnMap), formId);

      db.exec('COMMIT');

      logAudit(
        req.user!.id,
        getUserDisplayIdentifier(req.user!),
        'claims.table.create',
        tableName,
        `Desde formulario «${formRow.title}» · ${insertedCount} registro(s)`
      );

      const autoExport = triggerAutoExportToPhpMyAdmin({
        actorId: req.user!.id,
        actorEmail: getUserDisplayIdentifier(req.user!),
        reason: `tabla ${tableName} creada desde reclamaciones`,
        isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
      });

      const refreshedRow = db
        .prepare(
          `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                  cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                  u.full_name AS creator_name, cf.created_at, cf.updated_at
           FROM claim_forms cf
           LEFT JOIN users u ON u.id = cf.created_by
           WHERE cf.id = ? LIMIT 1`
        )
        .get(formId) as unknown as ClaimFormDbRow;

      const updatedTablesSet = new Set(
        getApplicationTables().map((t) => t.name.toLowerCase())
      );

      res.status(201).json({
        ok: true,
        tableName,
        insertedCount,
        autoExport,
        form: serializeClaimForm(refreshedRow, updatedTablesSet),
      });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(422).json({
        error: err instanceof Error ? err.message : 'No se pudo crear la base de datos.',
      });
    }
  }
);

app.post(
  '/api/claims/forms/:id/sync-table',
  requireAuth,
  requireSection('claimsCalls'),
  requirePermission('claims.manage'),
  requireAnyPermission(['db.write', 'db.schema']),
  (req: AuthedRequest, res) => {
    const formId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(formId) || formId < 1) {
      res.status(422).json({ error: 'ID de formulario inválido.' });
      return;
    }

    const formRow = db
      .prepare(
        `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                u.full_name AS creator_name, cf.created_at, cf.updated_at
         FROM claim_forms cf
         LEFT JOIN users u ON u.id = cf.created_by
         WHERE cf.id = ? LIMIT 1`
      )
      .get(formId) as unknown as ClaimFormDbRow | undefined;

    if (!formRow) {
      res.status(404).json({ error: 'Formulario no encontrado.' });
      return;
    }

    if (!formRow.linked_table_name || !isValidIdentifier(formRow.linked_table_name)) {
      res.status(422).json({ error: 'Este formulario aún no tiene una tabla vinculada.' });
      return;
    }

    const appTables = getApplicationTables();
    const targetTableMeta = appTables.find(
      (t) => t.name.toLowerCase() === formRow.linked_table_name!.toLowerCase()
    );
    if (!targetTableMeta) {
      res.status(404).json({
        error: `La tabla vinculada «${formRow.linked_table_name}» ya no existe. Crea una nueva desde las respuestas.`,
      });
      return;
    }

    const tableColsByName = new Map(
      targetTableMeta.columns.map((c) => [c.name.toLowerCase(), c])
    );

    let columnMap: {
      sourceFieldKey: string;
      columnName: string;
      type: 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';
    }[] = [];
    try {
      const parsed = JSON.parse(formRow.linked_column_map_json || '[]');
      if (Array.isArray(parsed)) columnMap = parsed;
    } catch {
      columnMap = [];
    }

    const activeMappings = columnMap.filter((m) =>
      tableColsByName.has(m.columnName.toLowerCase())
    );
    if (activeMappings.length === 0) {
      res.status(422).json({
        error: 'Ninguna columna del formulario coincide con la tabla vinculada actual.',
      });
      return;
    }

    const pendingResponses = db
      .prepare(
        `SELECT id, form_id, folio, channel, respondent_label, answers_json, synced_to_table_at, created_at
         FROM claim_form_responses
         WHERE form_id = ? AND synced_to_table_at IS NULL
         ORDER BY id ASC`
      )
      .all(formId) as unknown as ClaimResponseDbRow[];

    const metaColsPresent = ['folio', 'canal_respuesta', 'fecha_respuesta'].filter((c) =>
      tableColsByName.has(c)
    );
    const insertCols = [
      ...metaColsPresent,
      ...activeMappings.map(
        (m) => tableColsByName.get(m.columnName.toLowerCase())!.name
      ),
    ];

    db.exec('BEGIN');
    try {
      let insertedCount = 0;
      if (pendingResponses.length > 0) {
        const quotedCols = insertCols.map(quoteIdent).join(', ');
        const placeholders = insertCols.map(() => '?').join(', ');
        const insertStmt = db.prepare(
          `INSERT INTO ${quoteIdent(targetTableMeta.name)} (${quotedCols}) VALUES (${placeholders})`
        );
        const markStmt = db.prepare(
          `UPDATE claim_form_responses SET synced_to_table_at = datetime('now') WHERE id = ?`
        );

        for (const resp of pendingResponses) {
          let parsedAnswers: Record<string, unknown> = {};
          try {
            const p = JSON.parse(resp.answers_json);
            if (p && typeof p === 'object' && !Array.isArray(p)) {
              parsedAnswers = p as Record<string, unknown>;
            }
          } catch {
            parsedAnswers = {};
          }

          const values: (string | number | null)[] = [];
          for (const mc of metaColsPresent) {
            if (mc === 'folio') values.push(resp.folio);
            else if (mc === 'canal_respuesta') values.push(resp.channel);
            else values.push(resp.created_at);
          }

          for (const mapping of activeMappings) {
            const rawVal = parsedAnswers[mapping.sourceFieldKey];
            const normalizedRaw = Array.isArray(rawVal)
              ? rawVal.map((item) => String(item ?? '').trim()).filter(Boolean).join(', ')
              : rawVal;
            if (normalizedRaw === undefined || normalizedRaw === null || normalizedRaw === '') {
              values.push(null);
            } else if (mapping.type === 'BOOLEAN') {
              values.push(
                normalizedRaw === true ||
                  normalizedRaw === 1 ||
                  normalizedRaw === 'true' ||
                  normalizedRaw === '1'
                  ? 1
                  : 0
              );
            } else if (mapping.type === 'INTEGER') {
              const n = Array.isArray(rawVal)
                ? rawVal.length
                : Number.parseInt(String(normalizedRaw), 10);
              values.push(Number.isFinite(n) ? n : null);
            } else if (mapping.type === 'REAL') {
              const n = Number(String(normalizedRaw).replace(',', '.'));
              values.push(Number.isFinite(n) ? n : null);
            } else {
              values.push(String(normalizedRaw));
            }
          }

          insertStmt.run(...values);
          markStmt.run(resp.id);
          insertedCount++;
        }
      }

      db.exec('COMMIT');

      if (insertedCount > 0) {
        logAudit(
          req.user!.id,
          getUserDisplayIdentifier(req.user!),
          'claims.table.sync',
          targetTableMeta.name,
          `${insertedCount} nueva(s) respuesta(s) sincronizada(s)`
        );
        triggerAutoExportToPhpMyAdmin({
          actorId: req.user!.id,
          actorEmail: getUserDisplayIdentifier(req.user!),
          reason: `sincronización de reclamaciones en ${targetTableMeta.name}`,
          isRealAdmin: req.user!.roleSlug === 'administrador' && !req.realAdmin,
        });
      }

      const refreshedRow = db
        .prepare(
          `SELECT cf.id, cf.public_token, cf.title, cf.description, cf.fields_json, cf.status,
                  cf.linked_table_name, cf.linked_column_map_json, cf.created_by,
                  u.full_name AS creator_name, cf.created_at, cf.updated_at
           FROM claim_forms cf
           LEFT JOIN users u ON u.id = cf.created_by
           WHERE cf.id = ? LIMIT 1`
        )
        .get(formId) as unknown as ClaimFormDbRow;

      const updatedTablesSet = new Set(
        getApplicationTables().map((t) => t.name.toLowerCase())
      );

      res.json({
        ok: true,
        tableName: targetTableMeta.name,
        insertedCount,
        form: serializeClaimForm(refreshedRow, updatedTablesSet),
      });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(422).json({
        error: err instanceof Error ? err.message : 'No se pudieron sincronizar las respuestas.',
      });
    }
  }
);

// ==================== SQL DATABASE BACKUPS ====================

type BackupInterval = 'manual' | 'daily' | 'weekly' | 'monthly';
const VALID_BACKUP_INTERVALS = new Set<BackupInterval>(['manual', 'daily', 'weekly', 'monthly']);
const AUTO_BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');
const MAX_AUTO_BACKUPS_RETAINED = 10;
const AUTO_BACKUP_FILENAME_RE = /^[a-zA-Z0-9._-]+\.sql$/;
let autoBackupRunning = false;

function getSafeAutoBackupFilePath(filename: string): string | null {
  const safeName = path.basename(String(filename ?? '').trim());
  if (!safeName || !AUTO_BACKUP_FILENAME_RE.test(safeName)) {
    return null;
  }
  const resolved = path.resolve(AUTO_BACKUP_DIR, safeName);
  if (!resolved.startsWith(AUTO_BACKUP_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function pruneOldAutomaticBackups(): void {
  try {
    if (!fs.existsSync(AUTO_BACKUP_DIR)) return;
    const files = fs
      .readdirSync(AUTO_BACKUP_DIR)
      .filter((name) => /^basecore-auto-[a-zA-Z0-9_-]+\.sql$/.test(name))
      .map((name) => {
        const fullPath = getSafeAutoBackupFilePath(name);
        if (!fullPath) return null;
        try {
          const stat = fs.statSync(fullPath);
          return { name, fullPath, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((item): item is { name: string; fullPath: string; mtimeMs: number } => item !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of files.slice(MAX_AUTO_BACKUPS_RETAINED)) {
      try {
        fs.unlinkSync(stale.fullPath);
      } catch {
        // Ignore cleanup failure for locked files
      }
    }
  } catch {
    // Ignore backup pruning errors
  }
}

function executeAutomaticSqlBackup(
  actorId: number | null,
  actorLabel: string,
  trigger: 'scheduled' | 'manual_trigger'
): {
  filename: string;
  tablesCount: number;
  totalRows: number;
  byteSize: number;
  sha256: string;
  generatedAt: string;
} | null {
  if (autoBackupRunning) return null;
  autoBackupRunning = true;
  try {
    const result = generateSqlBackup({
      dialect: 'sqlite',
      scope: 'full',
      includeSchema: true,
      includeData: true,
      includeDrop: false,
      wrapTransaction: true,
      exportedBy: actorLabel,
    });

    if (result.tablesExported.length === 0) {
      return null;
    }

    fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
    const stamp = result.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
    const filename = `basecore-auto-${stamp}.sql`;
    const targetPath = getSafeAutoBackupFilePath(filename);
    if (!targetPath) {
      return null;
    }

    fs.writeFileSync(targetPath, result.sql, 'utf8');
    pruneOldAutomaticBackups();

    const metaSummary = `${
      trigger === 'scheduled' ? 'Automático' : 'Automático manual'
    } · Completa · SQLITE · ${result.tablesExported.length} tablas · ${result.totalRows} filas`;

    setSetting('last_sql_backup_at', result.generatedAt);
    setSetting('last_sql_backup_by', actorLabel);
    setSetting('last_sql_backup_meta', metaSummary);
    setSetting('last_auto_backup_file', filename);

    logAudit(
      actorId,
      actorLabel,
      'db.backup.auto',
      filename,
      `${metaSummary} · SHA-256 ${result.sha256.slice(0, 12)}`
    );

    return {
      filename,
      tablesCount: result.tablesExported.length,
      totalRows: result.totalRows,
      byteSize: result.byteSize,
      sha256: result.sha256,
      generatedAt: result.generatedAt,
    };
  } catch (err) {
    console.error('Error ejecutando respaldo SQL automático:', err);
    return null;
  } finally {
    autoBackupRunning = false;
  }
}

function runScheduledDatabaseBackupIfDue(): void {
  const summary = getBackupStatusSummary();
  if (summary.interval === 'manual' || !summary.isOverdue) {
    return;
  }
  executeAutomaticSqlBackup(null, 'sistema@basecore (automático)', 'scheduled');
}

function startScheduledDatabaseBackupWorker(): void {
  const initialTimer = setTimeout(() => {
    runScheduledDatabaseBackupIfDue();
  }, 5000);
  initialTimer.unref();

  const workerTimer = setInterval(() => {
    runScheduledDatabaseBackupIfDue();
  }, 60_000);
  workerTimer.unref();
}

function getBackupStatusSummary() {
  const rawInterval = getSetting('backup_schedule_interval', 'weekly') as BackupInterval;
  const interval: BackupInterval = VALID_BACKUP_INTERVALS.has(rawInterval) ? rawInterval : 'weekly';
  const lastBackupAt = getSetting('last_sql_backup_at', '') || null;
  const lastBackupBy = getSetting('last_sql_backup_by', '') || null;
  const lastBackupMeta = getSetting('last_sql_backup_meta', '') || null;
  const rawAutoFile = getSetting('last_auto_backup_file', '') || null;
  const safeAutoPath = rawAutoFile ? getSafeAutoBackupFilePath(rawAutoFile) : null;
  const lastAutoBackupFile =
    safeAutoPath && fs.existsSync(safeAutoPath) ? path.basename(safeAutoPath) : null;

  let nextDueAt: string | null = null;
  let isOverdue = false;

  if (interval !== 'manual') {
    const intervalMs =
      interval === 'daily'
        ? 24 * 60 * 60 * 1000
        : interval === 'weekly'
          ? 7 * 24 * 60 * 60 * 1000
          : 30 * 24 * 60 * 60 * 1000;

    if (!lastBackupAt) {
      isOverdue = true;
    } else {
      const lastMs = new Date(lastBackupAt).getTime();
      if (!Number.isNaN(lastMs)) {
        const dueMs = lastMs + intervalMs;
        nextDueAt = new Date(dueMs).toISOString();
        isOverdue = Date.now() >= dueMs;
      }
    }
  }

  return {
    interval,
    lastBackupAt,
    lastBackupBy,
    lastBackupMeta,
    lastAutoBackupFile,
    nextDueAt,
    isOverdue,
  };
}

app.get(
  '/api/db/backup/status',
  requireAuth,
  requirePermission('db.read'),
  (req: AuthedRequest, res) => {
    const canExportFull = req.user!.roleSlug === 'administrador' && !req.realAdmin;
    const summary = getBackupStatusSummary();
    const appTables = getApplicationTables().map((t) => ({
      name: t.name,
      rowCount: t.rowCount,
    }));

    const history = canExportFull
      ? db
          .prepare(
            "SELECT id, user_email, action, target, details, created_at FROM audit_logs WHERE action IN ('db.backup.sql', 'db.backup.schedule', 'db.backup.auto') ORDER BY id DESC LIMIT 15"
          )
          .all()
      : [];

    res.json({
      ...summary,
      canExportFull,
      applicationTables: appTables,
      systemTables: canExportFull ? [...INTERNAL_BACKUP_TABLE_ORDER] : [],
      history,
    });
  }
);

app.patch(
  '/api/db/backup/schedule',
  requireAuth,
  requireAdminRole,
  (req: AuthedRequest, res) => {
    if (req.realAdmin) {
      res.status(403).json({
        error: 'Vuelve a tu sesión real de Administrador para cambiar la periodicidad de respaldos.',
      });
      return;
    }

    const interval = String(req.body?.interval ?? '').trim() as BackupInterval;
    if (!VALID_BACKUP_INTERVALS.has(interval)) {
      res.status(422).json({ error: 'Periodicidad de respaldo no válida.' });
      return;
    }

    setSetting('backup_schedule_interval', interval);
    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      'db.backup.schedule',
      'system_settings',
      `Frecuencia de respaldo SQL automático configurada en: ${interval}`
    );

    const summary = getBackupStatusSummary();
    if (summary.interval !== 'manual' && summary.isOverdue) {
      const immediateTimer = setTimeout(() => {
        runScheduledDatabaseBackupIfDue();
      }, 200);
      immediateTimer.unref();
    }

    res.json(summary);
  }
);

app.post(
  '/api/db/backup/auto-run',
  requireAuth,
  requireAdminRole,
  (req: AuthedRequest, res) => {
    if (req.realAdmin) {
      res.status(403).json({
        error: 'Vuelve a tu sesión real de Administrador para ejecutar el respaldo automático.',
      });
      return;
    }

    const actor = getUserDisplayIdentifier(req.user!);
    const executed = executeAutomaticSqlBackup(req.user!.id, actor, 'manual_trigger');
    if (!executed) {
      res.status(409).json({
        error: 'Ya hay un respaldo en curso o no hay tablas disponibles para respaldar.',
      });
      return;
    }

    res.json({
      ok: true,
      ...executed,
      status: getBackupStatusSummary(),
    });
  }
);

app.get(
  '/api/db/backup/auto-latest',
  requireAuth,
  requireAdminRole,
  (req: AuthedRequest, res) => {
    if (req.realAdmin) {
      res.status(403).json({
        error: 'Vuelve a tu sesión real de Administrador para descargar el respaldo automático.',
      });
      return;
    }

    const rawFile = getSetting('last_auto_backup_file', '');
    const resolved = getSafeAutoBackupFilePath(rawFile);
    if (!resolved || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Aún no hay un respaldo automático disponible para descargar.' });
      return;
    }

    const safeFilename = path.basename(resolved);
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(resolved);
  }
);

app.post(
  '/api/db/backup/sql',
  requireAuth,
  requirePermission('db.read'),
  (req: AuthedRequest, res) => {
    const rawDialect = String(req.body?.dialect ?? 'sqlite').toLowerCase();
    const dialect: SqlBackupDialect =
      rawDialect === 'mysql' || rawDialect === 'pgsql' ? rawDialect : 'sqlite';

    const rawScope = String(req.body?.scope ?? 'business').toLowerCase();
    const scope: SqlBackupScope = rawScope === 'full' ? 'full' : 'business';

    if (scope === 'full' && (req.user!.roleSlug !== 'administrador' || req.realAdmin)) {
      res.status(403).json({
        error:
          'Solo el rol Administrador (en su sesión real) puede exportar la base de datos completa con tablas de sistema y usuarios.',
      });
      return;
    }

    const includeSchema = req.body?.includeSchema !== false;
    const includeData = req.body?.includeData !== false;
    const includeDrop = Boolean(req.body?.includeDrop);
    const wrapTransaction = req.body?.wrapTransaction !== false;
    const preview = Boolean(req.body?.preview);

    if (!includeSchema && !includeData) {
      res.status(422).json({
        error: 'Selecciona al menos la estructura (CREATE TABLE) o los datos (INSERT INTO).',
      });
      return;
    }

    const requestedTables = Array.isArray(req.body?.tables)
      ? req.body.tables.map((t: unknown) => String(t).trim()).filter(Boolean)
      : undefined;

    if (requestedTables && requestedTables.some((t: string) => !isValidIdentifier(t))) {
      res.status(422).json({ error: 'Lista de tablas contiene identificadores inválidos.' });
      return;
    }

    const exportedBy = getUserDisplayIdentifier(req.user!);
    const result = generateSqlBackup({
      dialect,
      scope,
      tables: requestedTables,
      includeSchema,
      includeData,
      includeDrop,
      wrapTransaction,
      exportedBy,
    });

    if (result.tablesExported.length === 0) {
      res.status(422).json({ error: 'No hay tablas seleccionadas válidas para exportar.' });
      return;
    }

    if (preview) {
      const maxPreviewChars = 120_000;
      const truncated = result.sql.length > maxPreviewChars;
      res.json({
        filename: result.filename,
        dialect: result.dialect,
        scope: result.scope,
        tablesExported: result.tablesExported,
        totalRows: result.totalRows,
        byteSize: result.byteSize,
        sha256: result.sha256,
        generatedAt: result.generatedAt,
        sqlPreview: truncated ? `${result.sql.slice(0, maxPreviewChars)}\n\n-- ... (vista previa truncada; descarga el archivo .sql completo)` : result.sql,
        truncated,
      });
      return;
    }

    const metaSummary = `${scope === 'full' ? 'Completa' : 'Negocio'} · ${dialect.toUpperCase()} · ${result.tablesExported.length} tablas · ${result.totalRows} filas`;
    setSetting('last_sql_backup_at', result.generatedAt);
    setSetting('last_sql_backup_by', exportedBy);
    setSetting('last_sql_backup_meta', metaSummary);

    logAudit(
      req.user!.id,
      exportedBy,
      'db.backup.sql',
      result.filename,
      `${metaSummary} · SHA-256 ${result.sha256.slice(0, 12)}`
    );

    const safeAsciiFilename = result.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeAsciiFilename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Backup-Checksum', result.sha256);
    res.setHeader('X-Backup-Rows', String(result.totalRows));
    res.setHeader('X-Backup-Tables', String(result.tablesExported.length));
    res.send(result.sql);
  }
);

app.get('/api/xampp/connection', requireAuth, requirePermission('db.read'), (_req, res) => {
  res.json({
    config: getPhpMyAdminConfigPublic(),
    tablesCount: getApplicationTables().length,
  });
});

app.put('/api/xampp/connection', requireAuth, requirePermission('db.read'), (req: AuthedRequest, res) => {
  try {
    const canUseFull = req.user!.roleSlug === 'administrador' && !req.realAdmin;
    const requestedScope = req.body?.exportScope === 'full' ? 'full' : 'business';
    if (requestedScope === 'full' && !canUseFull) {
      res.status(403).json({
        error: 'Solo el Administrador (en sesión real) puede configurar exportación completa con tablas de sistema.',
      });
      return;
    }

    const saved = savePhpMyAdminConfig({
      connectionMode:
        req.body?.connectionMode === 'apache'
          ? 'apache'
          : req.body?.connectionMode === 'mysql'
            ? 'mysql'
            : undefined,
      host: typeof req.body?.host === 'string' ? req.body.host : undefined,
      port: req.body?.port !== undefined ? Number(req.body.port) : undefined,
      database: typeof req.body?.database === 'string' ? req.body.database : undefined,
      username: typeof req.body?.username === 'string' ? req.body.username : undefined,
      password: typeof req.body?.password === 'string' ? req.body.password : undefined,
      clearPassword: Boolean(req.body?.clearPassword),
      phpMyAdminUrl: typeof req.body?.phpMyAdminUrl === 'string' ? req.body.phpMyAdminUrl : undefined,
      apacheUrl: typeof req.body?.apacheUrl === 'string' ? req.body.apacheUrl : undefined,
      apachePort: req.body?.apachePort !== undefined ? Number(req.body.apachePort) : undefined,
      apacheToken: typeof req.body?.apacheToken === 'string' ? req.body.apacheToken : undefined,
      clearApacheToken: Boolean(req.body?.clearApacheToken),
      exportScope: req.body?.exportScope !== undefined ? requestedScope : undefined,
      autoExportEnabled:
        typeof req.body?.autoExportEnabled === 'boolean' ? req.body.autoExportEnabled : undefined,
      backgroundSyncEnabled:
        typeof req.body?.backgroundSyncEnabled === 'boolean'
          ? req.body.backgroundSyncEnabled
          : undefined,
    });

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      saved.connectionMode === 'apache' ? 'apache.config.save' : 'phpmyadmin.config.save',
      saved.connectionMode === 'apache'
        ? `${saved.apacheUrl}:${saved.apachePort}`
        : `${saved.host}:${saved.port}/${saved.database}`,
      `Parámetros de conexión guardados (modo=${saved.connectionMode}, auto-export=${saved.autoExportEnabled ? 'activo' : 'inactivo'}, bg-3s=${saved.backgroundSyncEnabled ? 'activo' : 'inactivo'})`
    );

    res.json({ ok: true, config: saved });
  } catch (err) {
    res.status(422).json({
      error: err instanceof Error ? err.message : 'No se pudo guardar la configuración de conexión.',
    });
  }
});

app.post('/api/xampp/test-connection', requireAuth, requirePermission('db.read'), async (req: AuthedRequest, res) => {
  try {
    const canUseFull = req.user!.roleSlug === 'administrador' && !req.realAdmin;
    const requestedScope = req.body?.exportScope === 'full' ? 'full' : req.body?.exportScope === 'business' ? 'business' : undefined;
    if (requestedScope === 'full' && !canUseFull) {
      res.status(403).json({
        error: 'Solo el Administrador (en sesión real) puede usar el alcance completo.',
      });
      return;
    }

    const result = await testPhpMyAdminConnection({
      connectionMode:
        req.body?.connectionMode === 'apache'
          ? 'apache'
          : req.body?.connectionMode === 'mysql'
            ? 'mysql'
            : undefined,
      host: typeof req.body?.host === 'string' ? req.body.host : undefined,
      port: req.body?.port !== undefined ? Number(req.body.port) : undefined,
      database: typeof req.body?.database === 'string' ? req.body.database : undefined,
      username: typeof req.body?.username === 'string' ? req.body.username : undefined,
      password: typeof req.body?.password === 'string' ? req.body.password : undefined,
      clearPassword: Boolean(req.body?.clearPassword),
      phpMyAdminUrl: typeof req.body?.phpMyAdminUrl === 'string' ? req.body.phpMyAdminUrl : undefined,
      apacheUrl: typeof req.body?.apacheUrl === 'string' ? req.body.apacheUrl : undefined,
      apachePort: req.body?.apachePort !== undefined ? Number(req.body.apachePort) : undefined,
      apacheToken: typeof req.body?.apacheToken === 'string' ? req.body.apacheToken : undefined,
      clearApacheToken: Boolean(req.body?.clearApacheToken),
      exportScope: requestedScope,
      autoExportEnabled:
        typeof req.body?.autoExportEnabled === 'boolean' ? req.body.autoExportEnabled : undefined,
      backgroundSyncEnabled:
        typeof req.body?.backgroundSyncEnabled === 'boolean'
          ? req.body.backgroundSyncEnabled
          : undefined,
    });

    logAudit(
      req.user!.id,
      getUserDisplayIdentifier(req.user!),
      result.viaApache ? 'apache.connection.test' : 'phpmyadmin.connection.test',
      result.viaApache
        ? `${result.config.apacheUrl}`
        : `${result.config.host}:${result.config.port}/${result.config.database}`,
      result.connected
        ? `Conectado (${result.mysqlVersion || result.apacheServer || 'OK'})`
        : 'Modo snapshot SQL'
    );

    res.json(result);
  } catch (err) {
    res.status(422).json({
      error: err instanceof Error ? err.message : 'Error al probar la conexión.',
    });
  }
});

app.get('/api/xampp/apache-bridge.php', requireAuth, requirePermission('db.read'), (_req, res) => {
  const script = buildApacheBridgePhpScript();
  res.setHeader('Content-Type', 'application/x-httpd-php; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="apache_bridge.php"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(script);
});

app.post('/api/xampp/sync-now', requireAuth, requirePermission('db.read'), async (req: AuthedRequest, res) => {
  const canUseFull = req.user!.roleSlug === 'administrador' && !req.realAdmin;
  const rawScope = req.body?.scope === 'full' ? 'full' : req.body?.scope === 'business' ? 'business' : undefined;
  if (rawScope === 'full' && !canUseFull) {
    res.status(403).json({
      error: 'Solo el Administrador (en sesión real) puede exportar el proyecto completo.',
    });
    return;
  }

  const rawDbName = typeof req.body?.databaseName === 'string' ? req.body.databaseName.trim() : undefined;
  if (rawDbName && !isValidIdentifier(rawDbName)) {
    res.status(422).json({
      error: 'El nombre de la base de datos debe usar solo letras, números y guiones bajos.',
    });
    return;
  }

  const result = await syncDatabasesToPhpMyAdmin({
    actorId: req.user!.id,
    actorEmail: getUserDisplayIdentifier(req.user!),
    reason: 'exportación manual',
    scopeOverride: rawScope,
    databaseOverride: rawDbName,
    canUseFullScope: canUseFull,
  });

  res.json(result);
});

app.get('/api/xampp/export.sql', requireAuth, requirePermission('db.read'), (req: AuthedRequest, res) => {
  const isRealAdmin = req.user!.roleSlug === 'administrador' && !req.realAdmin;
  const file = getLatestExportFile(isRealAdmin);
  const safeFilename = file.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  res.setHeader('Content-Type', 'application/sql; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.sql);
});

app.post('/api/xampp/auto-sync-db', requireAuth, requirePermission('db.read'), (req: AuthedRequest, res) => {
  const rawScope = String(req.body?.scope ?? 'business').toLowerCase();
  const scope: SqlBackupScope = rawScope === 'full' ? 'full' : 'business';

  if (scope === 'full' && (req.user!.roleSlug !== 'administrador' || req.realAdmin)) {
    res.status(403).json({
      error:
        'Solo el rol Administrador (en su sesión real) puede exportar el proyecto completo con tablas de sistema y usuarios.',
    });
    return;
  }

  const rawDbName = String(req.body?.databaseName ?? 'basecore_db').trim() || 'basecore_db';
  if (!isValidIdentifier(rawDbName)) {
    res.status(422).json({
      error: 'El nombre de la base de datos debe usar solo letras, números y guiones bajos.',
    });
    return;
  }

  const includeCreateDatabase = req.body?.includeCreateDatabase !== false;
  const includeDrop = req.body?.includeDrop !== false;
  const includeData = req.body?.includeData !== false;

  const result = generateSqlBackup({
    dialect: 'mysql',
    scope,
    includeSchema: true,
    includeData,
    includeDrop,
    wrapTransaction: true,
    databaseName: rawDbName,
    includeCreateDatabase,
    exportedBy: getUserDisplayIdentifier(req.user!),
  });

  const stamp = result.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${rawDbName}-phpmyadmin-${scope}-${stamp}.sql`;

  logAudit(
    req.user!.id,
    getUserDisplayIdentifier(req.user!),
    'xampp.autosync',
    'phpmyadmin',
    `Exportación de proyecto para phpMyAdmin (${scope}, ${rawDbName}, ${result.tablesExported.length} tablas, ${result.totalRows} registros)`
  );

  res.json({
    ok: true,
    message: `Proyecto SQL listo para importar en phpMyAdmin (${result.tablesExported.length} tablas y ${result.totalRows} registros).`,
    sql: result.sql,
    filename,
    databaseName: rawDbName,
    scope,
    tablesExported: result.tablesExported,
    tablesCount: result.tablesExported.length,
    totalRows: result.totalRows,
    byteSize: result.byteSize,
    phpMyAdminUrl: 'http://localhost/phpmyadmin/',
    phpMyAdminImportUrl: 'http://localhost/phpmyadmin/index.php?route=/server/import',
  });
});

// ==================== CONFIGURABLE DASHBOARD WIDGETS ====================

interface WidgetRow {
  id: number;
  user_id: number;
  title: string;
  widget_type:
    | 'kpi'
    | 'gauge'
    | 'summary'
    | 'bar'
    | 'hbar'
    | 'pie'
    | 'line'
    | 'radar'
    | 'scatter'
    | 'table';
  table_name: string;
  config_json: string;
  span: number;
  position: number;
}

const VALID_KPI_AGGS = new Set(['count', 'sum', 'avg', 'min', 'max']);
const VALID_BAR_METRICS = new Set(['count', 'sum', 'avg']);
const VALID_DATE_GRANULARITIES = new Set(['raw', 'day', 'month']);

function seedDefaultDashboardWidgets(userId: number): void {
  const tables = getApplicationTables();
  const insert = db.prepare(
    'INSERT INTO dashboard_widgets (user_id, title, widget_type, table_name, config_json, span, position) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  let pos = 0;

  // Generar widgets inteligentes para las tablas existentes del usuario
  if (tables.length > 0) {
    for (const t of tables.slice(0, 3)) {
      insert.run(
        userId,
        `Registros en ${t.name}`,
        'kpi',
        t.name,
        JSON.stringify({ aggregation: 'count' }),
        2,
        pos++
      );
    }
    const first = tables[0];
    insert.run(
      userId,
      `Vista rápida de ${first.name}`,
      'table',
      first.name,
      JSON.stringify({
        columns: first.columns.slice(0, 5).map((c) => c.name),
        sortBy: first.columns.find((c) => c.pk)?.name ?? first.columns[0]?.name ?? 'id',
        sortDir: 'DESC',
        limit: 5,
      }),
      6,
      pos++
    );
  }

  setSetting(`dashboard_init_user_${userId}`, '1');
}

function validateAndNormalizeWidgetConfig(
  widgetType: string,
  tableName: string,
  rawConfig: Record<string, unknown>
): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  const tableMeta = getApplicationTables().find((t) => t.name === tableName);
  if (!tableMeta) {
    return { ok: false, error: 'La tabla seleccionada no existe o está protegida.' };
  }
  const validCols = new Set(tableMeta.columns.map((c) => c.name));

  if (widgetType === 'kpi' || widgetType === 'gauge') {
    const aggregation = String(rawConfig?.aggregation ?? 'count').toLowerCase();
    if (!VALID_KPI_AGGS.has(aggregation)) {
      return { ok: false, error: 'Operación de cálculo no válida.' };
    }
    const column = rawConfig?.column ? String(rawConfig.column) : undefined;
    if (aggregation !== 'count' && (!column || !validCols.has(column))) {
      return { ok: false, error: 'Selecciona una columna válida para calcular el indicador.' };
    }
    const prefix = String(rawConfig?.prefix ?? '').slice(0, 12);
    const suffix = String(rawConfig?.suffix ?? '').slice(0, 16);
    if (widgetType === 'gauge') {
      const targetRaw = Number(rawConfig?.target ?? 100);
      const target =
        Number.isFinite(targetRaw) && targetRaw > 0
          ? Math.min(1_000_000_000, Number(targetRaw.toFixed(2)))
          : 100;
      return { ok: true, config: { aggregation, column, prefix, suffix, target } };
    }
    return { ok: true, config: { aggregation, column, prefix, suffix } };
  }

  if (widgetType === 'summary') {
    const column = rawConfig?.column ? String(rawConfig.column) : '';
    if (!column || !validCols.has(column)) {
      return { ok: false, error: 'Selecciona una columna válida para el resumen estadístico.' };
    }
    const prefix = String(rawConfig?.prefix ?? '').slice(0, 12);
    const suffix = String(rawConfig?.suffix ?? '').slice(0, 16);
    return { ok: true, config: { column, prefix, suffix } };
  }

  if (
    widgetType === 'bar' ||
    widgetType === 'hbar' ||
    widgetType === 'pie' ||
    widgetType === 'line' ||
    widgetType === 'radar'
  ) {
    const groupBy = String(rawConfig?.groupBy ?? '');
    if (!groupBy || !validCols.has(groupBy)) {
      return { ok: false, error: 'Selecciona una columna válida para agrupar el reporte.' };
    }
    const metric = String(rawConfig?.metric ?? 'count').toLowerCase();
    if (!VALID_BAR_METRICS.has(metric)) {
      return { ok: false, error: 'Métrica de gráfico no válida.' };
    }
    const valueColumn = rawConfig?.valueColumn ? String(rawConfig.valueColumn) : undefined;
    if (metric !== 'count' && (!valueColumn || !validCols.has(valueColumn))) {
      return { ok: false, error: 'Selecciona una columna numérica válida para la métrica.' };
    }
    const rawLimit = Number(rawConfig?.limit ?? (widgetType === 'line' ? 24 : 8));
    const maxAllowed = widgetType === 'line' ? 36 : widgetType === 'hbar' ? 15 : 12;
    const limit = Number.isFinite(rawLimit) ? Math.max(3, Math.min(maxAllowed, Math.trunc(rawLimit))) : 8;
    const dateGranularityRaw = String(rawConfig?.dateGranularity ?? 'raw').toLowerCase();
    const dateGranularity = VALID_DATE_GRANULARITIES.has(dateGranularityRaw) ? dateGranularityRaw : 'raw';
    const rawVariant = String(rawConfig?.chartVariant ?? '');
    const chartVariant =
      widgetType === 'pie'
        ? rawVariant === 'pie'
          ? 'pie'
          : 'donut'
        : widgetType === 'line'
          ? rawVariant === 'line'
            ? 'line'
            : 'area'
          : undefined;
    return {
      ok: true,
      config: {
        groupBy,
        metric,
        valueColumn,
        limit,
        ...(widgetType === 'line' ? { dateGranularity } : {}),
        ...(chartVariant ? { chartVariant } : {}),
      },
    };
  }

  if (widgetType === 'scatter') {
    const xColumn = String(rawConfig?.xColumn ?? '');
    const yColumn = String(rawConfig?.yColumn ?? '');
    if (!xColumn || !validCols.has(xColumn)) {
      return { ok: false, error: 'Selecciona una columna válida para el eje X.' };
    }
    if (!yColumn || !validCols.has(yColumn)) {
      return { ok: false, error: 'Selecciona una columna válida para el eje Y.' };
    }
    const labelColumn =
      rawConfig?.labelColumn && validCols.has(String(rawConfig.labelColumn))
        ? String(rawConfig.labelColumn)
        : undefined;
    const rawLimit = Number(rawConfig?.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(5, Math.min(100, Math.trunc(rawLimit))) : 50;
    return {
      ok: true,
      config: { xColumn, yColumn, labelColumn, limit },
    };
  }

  if (widgetType === 'table') {
    const requestedCols = Array.isArray(rawConfig?.columns)
      ? rawConfig.columns.map(String).filter((c) => validCols.has(c))
      : [];
    const columns =
      requestedCols.length > 0 ? requestedCols.slice(0, 24) : tableMeta.columns.slice(0, 5).map((c) => c.name);
    const sortBy =
      rawConfig?.sortBy && validCols.has(String(rawConfig.sortBy))
        ? String(rawConfig.sortBy)
        : tableMeta.columns.find((c) => c.pk)?.name ?? tableMeta.columns[0]?.name ?? 'id';
    const sortDir = String(rawConfig?.sortDir ?? 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const rawLimit = Number(rawConfig?.limit ?? 5);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.trunc(rawLimit))) : 5;
    return { ok: true, config: { columns, sortBy, sortDir, limit } };
  }

  return { ok: false, error: 'Tipo de widget no soportado.' };
}

interface DashboardDataFilter {
  table: string;
  column: string;
  value: string;
}

function evaluateDashboardWidget(row: WidgetRow, activeFilters: DashboardDataFilter[] = []) {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.config_json || '{}');
  } catch {
    config = {};
  }

  const base = {
    id: row.id,
    title: row.title,
    widgetType: row.widget_type,
    tableName: row.table_name,
    config,
    span: Math.max(1, Math.min(6, Math.trunc(Number(row.span) || 1))) as 1 | 2 | 3 | 4 | 5 | 6,
    position: row.position,
  };

  const tableMeta = getApplicationTables().find((t) => t.name === row.table_name);
  if (!tableMeta) {
    return {
      ...base,
      status: 'missing_table' as const,
      errorMessage: `La tabla "${row.table_name}" ya no existe.`,
    };
  }

  const validCols = new Set(tableMeta.columns.map((c) => c.name));
  const safeTable = quoteIdent(tableMeta.name);

  const matchingFilters = activeFilters.filter(
    (f) => f.table === tableMeta.name && validCols.has(f.column) && f.value !== ''
  );
  const whereSql =
    matchingFilters.length > 0
      ? `WHERE ${matchingFilters.map((f) => `CAST(${quoteIdent(f.column)} AS TEXT) = ?`).join(' AND ')}`
      : '';
  const whereParams = matchingFilters.map((f) => f.value);

  if (row.widget_type === 'kpi' || row.widget_type === 'gauge') {
    const agg = String(config.aggregation ?? 'count').toLowerCase();
    const col = config.column ? String(config.column) : '';
    if (agg !== 'count' && (!col || !validCols.has(col))) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna "${col}" ya no existe en ${tableMeta.name}.`,
      };
    }

    const countRow = db
      .prepare(`SELECT COUNT(*) AS c FROM ${safeTable} ${whereSql}`)
      .get(...whereParams) as { c: number };
    let value = countRow.c;
    if (agg !== 'count') {
      const sqlAgg = agg.toUpperCase();
      const aggRow = db
        .prepare(
          `SELECT COALESCE(${sqlAgg}(CAST(${quoteIdent(col)} AS REAL)), 0) AS val FROM ${safeTable} ${whereSql}`
        )
        .get(...whereParams) as { val: number };
      value = Number((aggRow.val ?? 0).toFixed(2));
    }

    let unfilteredValue: number | undefined;
    let unfilteredRowCount: number | undefined;
    if (matchingFilters.length > 0) {
      const totalCountRow = db
        .prepare(`SELECT COUNT(*) AS c FROM ${safeTable}`)
        .get() as { c: number };
      unfilteredRowCount = totalCountRow.c;
      unfilteredValue = totalCountRow.c;
      if (agg !== 'count') {
        const sqlAgg = agg.toUpperCase();
        const totalAggRow = db
          .prepare(`SELECT COALESCE(${sqlAgg}(CAST(${quoteIdent(col)} AS REAL)), 0) AS val FROM ${safeTable}`)
          .get() as { val: number };
        unfilteredValue = Number((totalAggRow.val ?? 0).toFixed(2));
      }
    }

    if (row.widget_type === 'gauge') {
      const targetRaw = Number(config.target ?? 100);
      const target = Number.isFinite(targetRaw) && targetRaw > 0 ? targetRaw : 100;
      const progressPct = Number(((value / target) * 100).toFixed(1));
      return {
        ...base,
        status: 'ok' as const,
        data: {
          value,
          rowCount: countRow.c,
          target,
          progressPct,
          ...(unfilteredValue !== undefined ? { unfilteredValue, unfilteredRowCount } : {}),
        },
      };
    }

    return {
      ...base,
      status: 'ok' as const,
      data: {
        value,
        rowCount: countRow.c,
        ...(unfilteredValue !== undefined ? { unfilteredValue, unfilteredRowCount } : {}),
      },
    };
  }

  if (row.widget_type === 'summary') {
    const col = config.column ? String(config.column) : '';
    if (!col || !validCols.has(col)) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna "${col}" ya no existe en ${tableMeta.name}.`,
      };
    }

    const qCol = quoteIdent(col);
    const statsRow = db
      .prepare(
        `SELECT COUNT(*) AS totalRows,
                COUNT(${qCol}) AS nonNullCount,
                COALESCE(SUM(CAST(${qCol} AS REAL)), 0) AS sumVal,
                COALESCE(AVG(CAST(${qCol} AS REAL)), 0) AS avgVal,
                COALESCE(MIN(CAST(${qCol} AS REAL)), 0) AS minVal,
                COALESCE(MAX(CAST(${qCol} AS REAL)), 0) AS maxVal
         FROM ${safeTable} ${whereSql}`
      )
      .get(...whereParams) as {
      totalRows: number;
      nonNullCount: number;
      sumVal: number;
      avgVal: number;
      minVal: number;
      maxVal: number;
    };

    const sum = Number((statsRow.sumVal ?? 0).toFixed(2));
    const avg = Number((statsRow.avgVal ?? 0).toFixed(2));
    const min = Number((statsRow.minVal ?? 0).toFixed(2));
    const max = Number((statsRow.maxVal ?? 0).toFixed(2));

    return {
      ...base,
      status: 'ok' as const,
      data: {
        rowCount: statsRow.totalRows,
        value: sum,
        summary: {
          count: statsRow.nonNullCount,
          sum,
          avg,
          min,
          max,
        },
      },
    };
  }

  if (
    row.widget_type === 'bar' ||
    row.widget_type === 'hbar' ||
    row.widget_type === 'pie' ||
    row.widget_type === 'radar'
  ) {
    const groupBy = String(config.groupBy ?? '');
    const metric = String(config.metric ?? 'count').toLowerCase();
    const valueCol = config.valueColumn ? String(config.valueColumn) : '';
    const maxCap = row.widget_type === 'hbar' ? 15 : 12;
    const limit = Math.max(3, Math.min(maxCap, Math.trunc(Number(config.limit ?? 8) || 8)));

    if (!groupBy || !validCols.has(groupBy)) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna de agrupación "${groupBy}" ya no existe.`,
      };
    }
    if (metric !== 'count' && (!valueCol || !validCols.has(valueCol))) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna numérica "${valueCol}" ya no existe.`,
      };
    }

    const metricSql =
      metric === 'count'
        ? 'COUNT(*)'
        : `COALESCE(${metric.toUpperCase()}(CAST(${quoteIdent(valueCol)} AS REAL)), 0)`;

    const allBars = db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(CAST(${quoteIdent(groupBy)} AS TEXT)), ''), 'Sin definir') AS label,
                ${metricSql} AS value
         FROM ${safeTable}
         ${whereSql}
         GROUP BY ${quoteIdent(groupBy)}
         ORDER BY value DESC`
      )
      .all(...whereParams) as { label: string; value: number }[];

    const total = allBars.reduce((acc, b) => acc + Math.max(0, Number(b.value ?? 0)), 0);
    const bars = allBars.slice(0, limit).map((b) => ({
      label: String(b.label),
      value: Number(Number(b.value ?? 0).toFixed(2)),
    }));

    return {
      ...base,
      status: 'ok' as const,
      data: {
        bars,
        total: Number(total.toFixed(2)),
      },
    };
  }

  if (row.widget_type === 'line') {
    const groupBy = String(config.groupBy ?? '');
    const metric = String(config.metric ?? 'count').toLowerCase();
    const valueCol = config.valueColumn ? String(config.valueColumn) : '';
    const dateGranularity = String(config.dateGranularity ?? 'raw').toLowerCase();
    const limit = Math.max(3, Math.min(36, Math.trunc(Number(config.limit ?? 24) || 24)));

    if (!groupBy || !validCols.has(groupBy)) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna de serie "${groupBy}" ya no existe.`,
      };
    }
    if (metric !== 'count' && (!valueCol || !validCols.has(valueCol))) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna numérica "${valueCol}" ya no existe.`,
      };
    }

    const colExpr = `CAST(${quoteIdent(groupBy)} AS TEXT)`;
    const bucketExpr =
      dateGranularity === 'month'
        ? `substr(${colExpr}, 1, 7)`
        : dateGranularity === 'day'
          ? `substr(${colExpr}, 1, 10)`
          : colExpr;
    const labelExpr = `COALESCE(NULLIF(TRIM(${bucketExpr}), ''), 'Sin definir')`;
    const metricSql =
      metric === 'count'
        ? 'COUNT(*)'
        : `COALESCE(${metric.toUpperCase()}(CAST(${quoteIdent(valueCol)} AS REAL)), 0)`;

    const series = db
      .prepare(
        `SELECT ${labelExpr} AS label,
                ${metricSql} AS value
         FROM ${safeTable}
         ${whereSql}
         GROUP BY ${labelExpr}
         ORDER BY ${labelExpr} ASC
         LIMIT ?`
      )
      .all(...whereParams, limit) as { label: string; value: number }[];

    return {
      ...base,
      status: 'ok' as const,
      data: {
        series: series.map((pt) => ({
          label: String(pt.label),
          value: Number(Number(pt.value ?? 0).toFixed(2)),
        })),
      },
    };
  }

  if (row.widget_type === 'scatter') {
    const xCol = String(config.xColumn ?? '');
    const yCol = String(config.yColumn ?? '');
    const labelCol = config.labelColumn ? String(config.labelColumn) : '';
    const limit = Math.max(5, Math.min(100, Math.trunc(Number(config.limit ?? 50) || 50)));

    if (!xCol || !validCols.has(xCol)) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna X "${xCol}" ya no existe.`,
      };
    }
    if (!yCol || !validCols.has(yCol)) {
      return {
        ...base,
        status: 'missing_column' as const,
        errorMessage: `La columna Y "${yCol}" ya no existe.`,
      };
    }

    const qX = quoteIdent(xCol);
    const qY = quoteIdent(yCol);
    const labelExpr =
      labelCol && validCols.has(labelCol)
        ? `COALESCE(CAST(${quoteIdent(labelCol)} AS TEXT), '')`
        : "''";
    const scatterWhere = whereSql
      ? `${whereSql} AND ${qX} IS NOT NULL AND ${qY} IS NOT NULL`
      : `WHERE ${qX} IS NOT NULL AND ${qY} IS NOT NULL`;

    const rawPoints = db
      .prepare(
        `SELECT CAST(${qX} AS REAL) AS x,
                CAST(${qY} AS REAL) AS y,
                ${labelExpr} AS label
         FROM ${safeTable}
         ${scatterWhere}
         LIMIT ?`
      )
      .all(...whereParams, limit) as { x: number; y: number; label: string }[];

    const points = rawPoints
      .filter((p) => Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p, idx) => ({
        x: Number(Number(p.x).toFixed(2)),
        y: Number(Number(p.y).toFixed(2)),
        label: p.label ? String(p.label) : `#${idx + 1}`,
      }));

    return {
      ...base,
      status: 'ok' as const,
      data: { points },
    };
  }

  // table widget
  const configuredCols = Array.isArray(config.columns)
    ? config.columns.map(String).filter((c) => validCols.has(c))
    : [];
  const columns =
    configuredCols.length > 0 ? configuredCols : tableMeta.columns.slice(0, 5).map((c) => c.name);
  const sortBy =
    config.sortBy && validCols.has(String(config.sortBy))
      ? String(config.sortBy)
      : tableMeta.columns.find((c) => c.pk)?.name ?? columns[0];
  const sortDir = String(config.sortDir ?? 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  const limit = Math.max(1, Math.min(20, Math.trunc(Number(config.limit ?? 5) || 5)));

  const selectCols = columns.map(quoteIdent).join(', ');
  const countRow = db
    .prepare(`SELECT COUNT(*) AS c FROM ${safeTable} ${whereSql}`)
    .get(...whereParams) as { c: number };
  const rows = db
    .prepare(
      `SELECT ${selectCols} FROM ${safeTable} ${whereSql} ORDER BY ${quoteIdent(sortBy)} ${sortDir} LIMIT ?`
    )
    .all(...whereParams, limit) as Record<string, unknown>[];

  return {
    ...base,
    status: 'ok' as const,
    data: { columns, rows, totalRowCount: countRow.c },
  };
}

app.get(
  '/api/dashboard/widgets',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const initFlag = getSetting(`dashboard_init_user_${userId}`, '');
  let widgetRows = db
    .prepare('SELECT * FROM dashboard_widgets WHERE user_id = ? ORDER BY position ASC, id ASC')
    .all(userId) as unknown as WidgetRow[];

  if (widgetRows.length === 0 && initFlag !== '1') {
    seedDefaultDashboardWidgets(userId);
    widgetRows = db
      .prepare('SELECT * FROM dashboard_widgets WHERE user_id = ? ORDER BY position ASC, id ASC')
      .all(userId) as unknown as WidgetRow[];
  }

  let activeFilters: DashboardDataFilter[] = [];
  if (typeof req.query.filters === 'string' && req.query.filters.trim()) {
    try {
      const parsed = JSON.parse(req.query.filters);
      if (Array.isArray(parsed)) {
        activeFilters = parsed
          .slice(0, 10)
          .filter((f) => f && typeof f === 'object')
          .map((f) => ({
            table: String(f.table ?? ''),
            column: String(f.column ?? ''),
            value: String(f.value ?? ''),
          }))
          .filter((f) => f.table && f.column && f.value !== '');
      }
    } catch {
      activeFilters = [];
    }
  }

  const widgets = widgetRows.map((w) => evaluateDashboardWidget(w, activeFilters));
  const tables = getApplicationTables();
  res.json({ widgets, tables });
});

app.post(
  '/api/dashboard/widgets',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const title = String(req.body?.title ?? '').trim();
  const widgetType = String(req.body?.widgetType ?? 'kpi');
  const tableName = String(req.body?.tableName ?? '');
  const spanRaw = Math.trunc(Number(req.body?.span ?? 1));
  const span = spanRaw >= 1 && spanRaw <= 6 ? spanRaw : 1;
  const rawConfig = req.body?.config && typeof req.body.config === 'object' ? req.body.config : {};

  if (title.length < 2 || title.length > 80) {
    res.status(422).json({ error: 'El título del widget debe tener entre 2 y 80 caracteres.' });
    return;
  }

  const check = validateAndNormalizeWidgetConfig(widgetType, tableName, rawConfig);
  if (!check.ok) {
    res.status(422).json({ error: check.error });
    return;
  }

  const maxPosRow = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM dashboard_widgets WHERE user_id = ?')
    .get(userId) as { max_pos: number };

  const info = db
    .prepare(
      'INSERT INTO dashboard_widgets (user_id, title, widget_type, table_name, config_json, span, position) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      userId,
      title,
      widgetType,
      tableName,
      JSON.stringify(check.config),
      span,
      maxPosRow.max_pos + 1
    );

  setSetting(`dashboard_init_user_${userId}`, '1');
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

app.put(
  '/api/dashboard/widgets/:id',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
    const widgetId = Number(req.params.id);
    const existing = db
      .prepare('SELECT * FROM dashboard_widgets WHERE id = ? AND user_id = ? LIMIT 1')
      .get(widgetId, req.user!.id) as WidgetRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Widget no encontrado.' });
      return;
    }

    const title = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
    const widgetType =
      req.body?.widgetType !== undefined ? String(req.body.widgetType) : existing.widget_type;
    const tableName =
      req.body?.tableName !== undefined ? String(req.body.tableName) : existing.table_name;
    const spanRaw =
      req.body?.span !== undefined ? Math.trunc(Number(req.body.span)) : existing.span;
    const span = spanRaw >= 1 && spanRaw <= 6 ? spanRaw : existing.span;
    const rawConfig =
      req.body?.config && typeof req.body.config === 'object'
        ? req.body.config
        : JSON.parse(existing.config_json || '{}');

    if (title.length < 2 || title.length > 80) {
      res.status(422).json({ error: 'El título debe tener entre 2 y 80 caracteres.' });
      return;
    }

    const check = validateAndNormalizeWidgetConfig(widgetType, tableName, rawConfig);
    if (!check.ok) {
      res.status(422).json({ error: check.error });
      return;
    }

    db.prepare(
      'UPDATE dashboard_widgets SET title = ?, widget_type = ?, table_name = ?, config_json = ?, span = ? WHERE id = ? AND user_id = ?'
    ).run(
      title,
      widgetType,
      tableName,
      JSON.stringify(check.config),
      span,
      widgetId,
      req.user!.id
    );

    res.json({ ok: true });
  }
);

app.patch(
  '/api/dashboard/widgets/reorder',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
    const orderedIds = Array.isArray(req.body?.orderedIds)
      ? req.body.orderedIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    const stmt = db.prepare(
      'UPDATE dashboard_widgets SET position = ? WHERE id = ? AND user_id = ?'
    );
    db.exec('BEGIN');
    try {
      orderedIds.forEach((id: number, idx: number) => {
        stmt.run(idx, id, req.user!.id);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ ok: true });
  }
);

app.delete(
  '/api/dashboard/widgets/:id',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
    const widgetId = Number(req.params.id);
    db.prepare('DELETE FROM dashboard_widgets WHERE id = ? AND user_id = ?').run(
      widgetId,
      req.user!.id
    );
    setSetting(`dashboard_init_user_${req.user!.id}`, '1');
    res.json({ ok: true });
  }
);

app.post(
  '/api/dashboard/widgets/reset',
  requireAuth,
  requirePermission('db.read'),
  requireSection('dashboard'),
  (req: AuthedRequest, res) => {
    db.prepare('DELETE FROM dashboard_widgets WHERE user_id = ?').run(req.user!.id);
    seedDefaultDashboardWidgets(req.user!.id);
    res.json({ ok: true });
  }
);

// ==================== AUDIT LOGS ====================

app.get('/api/audit', requireAuth, requireSection('audit'), (req: AuthedRequest, res) => {
  if (!req.user!.permissions.includes('audit.view') && req.user!.roleSlug !== 'administrador') {
    res.status(403).json({ error: 'No tienes el permiso requerido (audit.view).' });
    return;
  }

  const logs = db
    .prepare(
      'SELECT id, user_id, user_email, action, target, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 200'
    )
    .all();
  const totalRow = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get() as { count: number };
  res.json({ logs, totalCount: totalRow.count });
});

app.post('/api/audit/bulk-delete', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el rol Administrador puede eliminar registros de auditoría.',
    });
    return;
  }

  const rawIds = req.body?.ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    res.status(400).json({ error: 'Selecciona al menos un registro de auditoría para eliminar.' });
    return;
  }

  const ids = Array.from(
    new Set(
      rawIds
        .slice(0, 500)
        .map((val) => Number(val))
        .filter((num) => Number.isInteger(num) && num > 0)
    )
  );

  if (ids.length === 0) {
    res.status(400).json({ error: 'Los identificadores seleccionados no son válidos.' });
    return;
  }

  const placeholders = ids.map(() => '?').join(', ');
  const info = db.prepare(`DELETE FROM audit_logs WHERE id IN (${placeholders})`).run(...ids);
  res.json({ ok: true, deletedCount: info.changes, deletedIds: ids });
});

app.delete('/api/audit/:id', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el rol Administrador puede eliminar registros de actividad.',
    });
    return;
  }

  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Identificador de registro no válido.' });
    return;
  }

  const info = db.prepare('DELETE FROM audit_logs WHERE id = ?').run(logId);
  if (info.changes === 0) {
    res.status(404).json({ error: 'El registro de actividad no existe.' });
    return;
  }

  res.json({ ok: true, deletedId: logId });
});

app.delete('/api/audit', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleSlug !== 'administrador') {
    res.status(403).json({
      error: 'Solo el rol Administrador puede eliminar el historial de actividad.',
    });
    return;
  }

  const info = db.prepare('DELETE FROM audit_logs').run();
  res.json({ ok: true, deletedCount: info.changes });
});

// ==================== ADMIN APPLICATION UPDATE & REAL-TIME SYNC ====================

interface WsClientState {
  authenticated: boolean;
  userId: number | null;
  isAlive: boolean;
}

const wsClients = new Map<WebSocket, WsClientState>();

function getAuthenticatedWsClientCount(): number {
  let count = 0;
  for (const [client, state] of wsClients.entries()) {
    if (state.authenticated && client.readyState === client.OPEN) {
      count += 1;
    }
  }
  return count;
}

function broadcastAppUpdate(payload: unknown): number {
  const encoded = JSON.stringify({
    type: 'app:update_published',
    payload,
  });
  let notified = 0;
  for (const [client, state] of wsClients.entries()) {
    if (state.authenticated && client.readyState === client.OPEN) {
      try {
        client.send(encoded);
        notified += 1;
      } catch {
        // Ignore single socket send failures
      }
    }
  }
  return notified;
}

app.get('/api/app/version', requireAuth, (_req: AuthedRequest, res) => {
  res.json({
    ...getAppUpdateState(),
    connectedClients: getAuthenticatedWsClientCount(),
  });
});

app.post('/api/app/refresh-session', requireAuth, (req: AuthedRequest, res) => {
  const newExpiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  if (req.rawToken) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
      newExpiresAt,
      hashToken(req.rawToken)
    );
  }

  res.json({
    ok: true,
    expiresAt: newExpiresAt,
    user: req.user,
    sidebarTitles: getSidebarCustomTitles(),
    pendingRegistrationsCount:
      req.user!.roleSlug === 'administrador' && !req.realAdmin ? countPendingRegistrations() : 0,
    impersonatedBy: req.realAdmin
      ? {
          id: req.realAdmin.id,
          fullName: req.realAdmin.fullName,
          username: req.realAdmin.username,
          email: req.realAdmin.email,
        }
      : null,
    appState: {
      ...getAppUpdateState(),
      connectedClients: getAuthenticatedWsClientCount(),
    },
  });
});

app.post('/api/admin/app-update', requireAuth, (req: AuthedRequest, res) => {
  const actorUser = req.user!;
  const isAdminUser =
    actorUser.roleSlug === 'administrador' ||
    actorUser.roleSlug === 'admin' ||
    actorUser.roleSlug.startsWith('administrador-') ||
    actorUser.roleName.trim().toLowerCase() === 'administrador' ||
    actorUser.permissions.includes('roles.manage');

  if (!isAdminUser) {
    res.status(403).json({
      error: 'Solo los usuarios con rol Administrador pueden enviar actualizaciones de la aplicación.',
    });
    return;
  }

  try {
    const actor = getUserDisplayIdentifier(req.user!);
    const releaseNotes = typeof req.body?.releaseNotes === 'string' ? req.body.releaseNotes : '';
    const summary = runNonDestructiveAppUpdate(actor, releaseNotes);
    const notifiedClientsCount = broadcastAppUpdate({
      revision: summary.revision,
      appVersion: summary.appVersion,
      updatedAt: summary.updatedAt,
      updatedBy: summary.updatedBy,
      releaseNotes: summary.releaseNotes,
    });

    logAudit(
      req.user!.id,
      actor,
      'app.update',
      'system',
      `Actualización Rev. #${summary.revision} enviada a ${notifiedClientsCount} sesión(es) manteniendo intactas ${summary.tablesPreserved} tabla(s) y ${summary.totalRowsPreserved} registro(s)${
        summary.releaseNotes ? ` · "${summary.releaseNotes}"` : ''
      }`
    );
    res.json({ ok: true, ...summary, notifiedClientsCount });
  } catch (err) {
    res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'No se pudo completar el envío de la actualización de la aplicación.',
    });
  }
});

// ==================== PHP PROJECT EXPORT ====================

app.get(
  '/api/php-project/files',
  requireAuth,
  requirePermission('php.export'),
  requireSection('php'),
  (req, res) => {
    const rawDriver = String(req.query.driver ?? 'mysql');
    const driver: PhpDriver = rawDriver === 'sqlite' || rawDriver === 'pgsql' ? rawDriver : 'mysql';
    res.json({ driver, files: getPhpProjectFiles(driver) });
  }
);

app.get(
  '/api/php-project/download',
  requireAuth,
  requirePermission('php.export'),
  requireSection('php'),
  async (req: AuthedRequest, res) => {
    const rawDriver = String(req.query.driver ?? 'mysql');
    const driver: PhpDriver = rawDriver === 'sqlite' || rawDriver === 'pgsql' ? rawDriver : 'mysql';
    const includeLiveSql = String(req.query.includeLiveSql ?? '') === '1';
    const files = getPhpProjectFiles(driver);

    const zip = new JSZip();
    for (const file of files) {
      zip.file(`basecore-php/${file.path}`, file.content);
    }

    if (includeLiveSql && req.user!.permissions.includes('db.read')) {
      const canFull = req.user!.roleSlug === 'administrador' && !req.realAdmin;
      const rawDbName = String(req.query.databaseName ?? 'basecore_db').trim();
      const dbName = isValidIdentifier(rawDbName) ? rawDbName : 'basecore_db';
      const sqlBackup = generateSqlBackup({
        dialect: 'mysql',
        scope: canFull ? 'full' : 'business',
        includeSchema: true,
        includeData: true,
        includeDrop: true,
        wrapTransaction: true,
        databaseName: dbName,
        includeCreateDatabase: true,
        exportedBy: getUserDisplayIdentifier(req.user!),
      });
      zip.file('basecore-php/database/importar_phpmyadmin.sql', sqlBackup.sql);
    }

    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    logAudit(req.user!.id, getUserDisplayIdentifier(req.user!), 'php.export.zip', `driver:${driver}`, 'Descarga proyecto PHP');

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="basecore-php-${driver}.zip"`);
    res.send(buffer);
  }
);

// ==================== STATIC / VITE SERVER ====================

async function startServer() {
  const port = process.env.NODE_ENV === 'production' ? Number(process.env.PORT) || 3000 : 3000;
  const httpServer = http.createServer(app);
  const hmrDisabled = process.env.DISABLE_HMR === 'true';

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 8192,
  });

  wss.on('connection', (ws) => {
    const state: WsClientState = { authenticated: false, userId: null, isAlive: true };
    wsClients.set(ws, state);

    const authTimeout = setTimeout(() => {
      if (!state.authenticated && ws.readyState === ws.OPEN) {
        ws.close(4001, 'Authentication required');
      }
    }, 10000);

    ws.on('pong', () => {
      state.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (parsed.type === 'auth' && typeof parsed.token === 'string') {
          const verified = verifySessionToken(parsed.token.trim());
          if (!verified) {
            ws.send(JSON.stringify({ type: 'auth:error', error: 'Sesión expirada o inválida.' }));
            ws.close(4001, 'Invalid session');
            return;
          }
          clearTimeout(authTimeout);
          state.authenticated = true;
          state.userId = verified.user.id;
          ws.send(
            JSON.stringify({
              type: 'app:version',
              payload: {
                ...getAppUpdateState(),
                connectedClients: getAuthenticatedWsClientCount(),
              },
            })
          );
          return;
        }
        if (parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      wsClients.delete(ws);
    });

    ws.on('error', () => {
      clearTimeout(authTimeout);
      wsClients.delete(ws);
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const [client, state] of wsClients.entries()) {
      if (!state.isAlive) {
        client.terminate();
        wsClients.delete(client);
        continue;
      }
      state.isAlive = false;
      if (client.readyState === client.OPEN) {
        client.ping();
      }
    }
  }, 30000);
  heartbeatInterval.unref();

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = '/';
    }
    if (pathname === '/api/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }
    if (hmrDisabled) {
      socket.destroy();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ws: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });

    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed) {
            next();
            return;
          }
          const patched = transformed.code
            .replace('transport.connect(createHMRHandler(handleMessage));', '/* HMR disabled */')
            .replace('else throw new SendBeforeConnectError("send was called before connect");', 'else return;')
            .replace('else throw new SendBeforeConnectError("invoke was called before connect");', 'else return;');
          res.setHeader('Content-Type', 'application/javascript');
          res.setHeader('Cache-Control', 'no-cache');
          res.send(patched);
        } catch (err) {
          next(err);
        }
      });
    }

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`BaseCore server running on http://0.0.0.0:${port}`);
  });
}

startServer();
