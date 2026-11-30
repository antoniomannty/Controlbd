import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import mysql from 'mysql2/promise';
import {
  getApplicationTables,
  getSetting,
  isValidIdentifier,
  logAudit,
  setSetting,
} from './db.ts';
import { generateSqlBackup, type SqlBackupScope } from './sqlExport.ts';

const EXPORT_DIR = path.resolve(process.cwd(), 'data');
const EXPORT_FILE = path.join(EXPORT_DIR, 'phpmyadmin_export.sql');

let lastBgCheckAt: string | null = null;
let bgRunsCount = 0;

export type ConnectionMode = 'mysql' | 'apache';

export interface PhpMyAdminConfigPublic {
  connectionMode: ConnectionMode;
  host: string;
  port: number;
  database: string;
  username: string;
  hasPassword: boolean;
  phpMyAdminUrl: string;
  apacheUrl: string;
  apachePort: number;
  hasApacheToken: boolean;
  exportScope: SqlBackupScope;
  autoExportEnabled: boolean;
  backgroundSyncEnabled: boolean;
  lastBgCheckAt: string | null;
  bgRunsCount: number;
  lastSyncAt: string | null;
  lastSyncStatus: 'idle' | 'pushed' | 'snapshot' | 'error';
  lastSyncMessage: string;
  lastSyncTablesCount: number;
  lastSyncRowsCount: number;
  lastSyncFilename: string;
}

interface PhpMyAdminConfigInternal extends PhpMyAdminConfigPublic {
  password: string;
  apacheToken: string;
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

function readInternalConfig(): PhpMyAdminConfigInternal {
  const rawMode = getSetting('phpmyadmin_connection_mode', 'mysql');
  const connectionMode: ConnectionMode = rawMode === 'apache' ? 'apache' : 'mysql';
  const host = getSetting('phpmyadmin_host', '127.0.0.1').trim() || '127.0.0.1';
  const portRaw = Number.parseInt(getSetting('phpmyadmin_port', '3306'), 10);
  const port = Number.isFinite(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 3306;
  const databaseRaw = getSetting('phpmyadmin_database', 'basecore_db').trim();
  const database = isValidIdentifier(databaseRaw) ? databaseRaw : 'basecore_db';
  const username = getSetting('phpmyadmin_username', 'root').trim() || 'root';
  const password = getSetting('phpmyadmin_password', '');
  const phpMyAdminUrl =
    getSetting('phpmyadmin_url', 'http://localhost/phpmyadmin/').trim() ||
    'http://localhost/phpmyadmin/';

  const apacheUrl =
    getSetting('phpmyadmin_apache_url', 'http://localhost/basecore/apache_bridge.php').trim() ||
    'http://localhost/basecore/apache_bridge.php';
  const apachePortRaw = Number.parseInt(getSetting('phpmyadmin_apache_port', '80'), 10);
  const apachePort =
    Number.isFinite(apachePortRaw) && apachePortRaw >= 1 && apachePortRaw <= 65535
      ? apachePortRaw
      : 80;
  const apacheToken = getSetting('phpmyadmin_apache_token', '');

  const exportScope: SqlBackupScope =
    getSetting('phpmyadmin_export_scope', 'business') === 'full' ? 'full' : 'business';
  const autoExportEnabled = getSetting('phpmyadmin_auto_export', '1') !== '0';
  const backgroundSyncEnabled = getSetting('phpmyadmin_bg_sync_3s', '1') !== '0';

  const lastSyncAt = getSetting('phpmyadmin_last_sync_at', '') || null;
  const rawStatus = getSetting('phpmyadmin_last_sync_status', 'idle');
  const lastSyncStatus =
    rawStatus === 'pushed' || rawStatus === 'snapshot' || rawStatus === 'error'
      ? rawStatus
      : 'idle';
  const lastSyncMessage = getSetting('phpmyadmin_last_sync_message', '');
  const lastSyncTablesCount =
    Number.parseInt(getSetting('phpmyadmin_last_sync_tables', '0'), 10) || 0;
  const lastSyncRowsCount =
    Number.parseInt(getSetting('phpmyadmin_last_sync_rows', '0'), 10) || 0;
  const lastSyncFilename = getSetting('phpmyadmin_last_sync_filename', '');

  return {
    connectionMode,
    host,
    port,
    database,
    username,
    password,
    hasPassword: password.length > 0,
    phpMyAdminUrl,
    apacheUrl,
    apachePort,
    apacheToken,
    hasApacheToken: apacheToken.length > 0,
    exportScope,
    autoExportEnabled,
    backgroundSyncEnabled,
    lastBgCheckAt,
    bgRunsCount,
    lastSyncAt,
    lastSyncStatus,
    lastSyncMessage,
    lastSyncTablesCount,
    lastSyncRowsCount,
    lastSyncFilename,
  };
}

export function getPhpMyAdminConfigPublic(): PhpMyAdminConfigPublic {
  const { password: _pwd, apacheToken: _tok, ...pub } = readInternalConfig();
  return pub;
}

function isBlockedMetadataHost(rawHost: string): boolean {
  const lower = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower.startsWith('169.254.') ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata' ||
    lower.startsWith('fe80:')
  );
}

function isRestrictedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = ip.startsWith('::ffff:') ? ip.slice(7) : ip;

  if (net.isIPv4(mapped)) {
    const parts = mapped.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe80') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    return false;
  }

  return true;
}

function parseApacheBridgeUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('La URL de Apache no tiene un formato válido.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('La URL de Apache debe usar protocolo http:// o https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('La URL de Apache no debe incluir credenciales embebidas.');
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new Error('El destino de Apache apunta a una dirección restringida.');
  }
  return parsed;
}

function isLocalOrPrivateApacheHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower === 'host.docker.internal'
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isRestrictedIpAddress(lower);
  }
  return false;
}

async function resolvePublicApacheFetchUrl(
  rawUrl: string,
  portOverride?: number
): Promise<{ safeToFetch: boolean; url: URL; reason?: string }> {
  const parsed = parseApacheBridgeUrl(rawUrl);

  if (
    portOverride &&
    Number.isFinite(portOverride) &&
    portOverride >= 1 &&
    portOverride <= 65535 &&
    !parsed.port
  ) {
    const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
    if (portOverride !== defaultPort) {
      parsed.port = String(Math.trunc(portOverride));
    }
  }

  if (isLocalOrPrivateApacheHostname(parsed.hostname)) {
    return {
      safeToFetch: false,
      url: parsed,
      reason: 'local_or_private',
    };
  }

  try {
    const addresses = await dns.lookup(parsed.hostname, { all: true });
    if (addresses.length === 0 || addresses.some((a) => isRestrictedIpAddress(a.address))) {
      return {
        safeToFetch: false,
        url: parsed,
        reason: 'local_or_private',
      };
    }
  } catch {
    return {
      safeToFetch: false,
      url: parsed,
      reason: 'dns_unreachable',
    };
  }

  return { safeToFetch: true, url: parsed };
}

export function savePhpMyAdminConfig(input: {
  connectionMode?: ConnectionMode;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  phpMyAdminUrl?: string;
  apacheUrl?: string;
  apachePort?: number;
  apacheToken?: string;
  clearApacheToken?: boolean;
  exportScope?: SqlBackupScope;
  autoExportEnabled?: boolean;
  backgroundSyncEnabled?: boolean;
}): PhpMyAdminConfigPublic {
  if (input.connectionMode === 'mysql' || input.connectionMode === 'apache') {
    setSetting('phpmyadmin_connection_mode', input.connectionMode);
  }
  if (typeof input.host === 'string' && input.host.trim()) {
    const cleanHost = input.host.trim().slice(0, 120);
    if (!/^[a-zA-Z0-9._:\-]+$/.test(cleanHost) || isBlockedMetadataHost(cleanHost)) {
      throw new Error('El host de MySQL contiene caracteres no válidos o una dirección restringida.');
    }
    setSetting('phpmyadmin_host', cleanHost);
  }
  if (typeof input.port === 'number' && Number.isFinite(input.port)) {
    const clamped = Math.min(65535, Math.max(1, Math.trunc(input.port)));
    setSetting('phpmyadmin_port', String(clamped));
  }
  if (typeof input.database === 'string' && input.database.trim()) {
    const dbName = input.database.trim();
    if (!isValidIdentifier(dbName)) {
      throw new Error(
        'El nombre de la base de datos debe usar solo letras, números y guiones bajos.'
      );
    }
    setSetting('phpmyadmin_database', dbName);
  }
  if (typeof input.username === 'string' && input.username.trim()) {
    setSetting('phpmyadmin_username', input.username.trim().slice(0, 80));
  }
  if (input.clearPassword) {
    setSetting('phpmyadmin_password', '');
  } else if (typeof input.password === 'string' && input.password !== '') {
    setSetting('phpmyadmin_password', input.password);
  }
  if (typeof input.phpMyAdminUrl === 'string' && input.phpMyAdminUrl.trim()) {
    const rawUrl = input.phpMyAdminUrl.trim();
    if (/^https?:\/\//i.test(rawUrl)) {
      setSetting('phpmyadmin_url', rawUrl.slice(0, 250));
    }
  }
  if (typeof input.apacheUrl === 'string' && input.apacheUrl.trim()) {
    const validated = parseApacheBridgeUrl(input.apacheUrl);
    setSetting('phpmyadmin_apache_url', validated.toString().slice(0, 300));
  }
  if (typeof input.apachePort === 'number' && Number.isFinite(input.apachePort)) {
    const clamped = Math.min(65535, Math.max(1, Math.trunc(input.apachePort)));
    setSetting('phpmyadmin_apache_port', String(clamped));
  }
  if (input.clearApacheToken) {
    setSetting('phpmyadmin_apache_token', '');
  } else if (typeof input.apacheToken === 'string' && input.apacheToken !== '') {
    setSetting('phpmyadmin_apache_token', input.apacheToken.slice(0, 200));
  }
  if (input.exportScope === 'full' || input.exportScope === 'business') {
    setSetting('phpmyadmin_export_scope', input.exportScope);
  }
  if (typeof input.autoExportEnabled === 'boolean') {
    setSetting('phpmyadmin_auto_export', input.autoExportEnabled ? '1' : '0');
  }
  if (typeof input.backgroundSyncEnabled === 'boolean') {
    setSetting('phpmyadmin_bg_sync_3s', input.backgroundSyncEnabled ? '1' : '0');
  }

  return getPhpMyAdminConfigPublic();
}

function buildPhpMyAdminImportUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return `${clean}/index.php?route=/server/import`;
}

function formatMysqlConnectionError(err: unknown, host: string, port: number): {
  unreachable: boolean;
  code: string;
  friendlyMessage: string;
} {
  const anyErr = err as { code?: string; message?: string } | undefined;
  const code = String(anyErr?.code ?? '');
  const rawMessage = String(anyErr?.message ?? 'Error de conexión');

  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    rawMessage.toLowerCase().includes('timeout')
  ) {
    const isLoopback = host === '127.0.0.1' || host.toLowerCase() === 'localhost';
    return {
      unreachable: true,
      code,
      friendlyMessage: isLoopback
        ? `Configuración guardada (${host}:${port}). El servidor MySQL local no es accesible directamente desde el entorno remoto; puedes generar y descargar manualmente el archivo .sql cuando lo necesites.`
        : `No se pudo alcanzar el servidor MySQL en ${host}:${port} (${code || 'sin respuesta'}). Puedes generar y descargar el script .sql manualmente para importarlo en phpMyAdmin.`,
    };
  }

  if (code === 'ER_ACCESS_DENIED_ERROR') {
    return {
      unreachable: false,
      code,
      friendlyMessage: `Credenciales rechazadas por MySQL (${host}:${port}): verifica usuario y contraseña.`,
    };
  }

  return {
    unreachable: false,
    code,
    friendlyMessage: `Error MySQL (${code || 'ERROR'}): ${rawMessage}`,
  };
}

async function pingApacheBridge(cfg: PhpMyAdminConfigInternal): Promise<{
  ok: boolean;
  connected: boolean;
  mode: 'direct' | 'snapshot';
  mysqlVersion?: string;
  apacheServer?: string;
  message: string;
}> {
  const resolved = await resolvePublicApacheFetchUrl(cfg.apacheUrl, cfg.apachePort);
  if (!resolved.safeToFetch) {
    return {
      ok: true,
      connected: false,
      mode: 'snapshot',
      message:
        resolved.reason === 'local_or_private'
          ? `Configuración Apache guardada (${cfg.apacheUrl}). Para sincronizar automáticamente desde este servidor remoto mediante Apache, coloca apache_bridge.php en tu XAMPP/Apache y expón su URL pública HTTPS (o usa el script .sql descargable).`
          : `Configuración Apache guardada (${cfg.apacheUrl}). No se pudo resolver el host público de Apache en este momento; el respaldo .sql sigue disponible.`,
    };
  }

  const pingUrl = new URL(resolved.url.toString());
  pingUrl.searchParams.set('action', 'ping');

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (cfg.apacheToken) {
    headers['X-BaseCore-Bridge-Token'] = cfg.apacheToken;
  }

  try {
    const response = await fetch(pingUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    });

    const serverHeader = response.headers.get('server') ?? '';
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        connected: false,
        mode: 'snapshot',
        apacheServer: serverHeader || undefined,
        message: 'El servidor Apache rechazó el token del puente (401/403). Verifica el token configurado.',
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        connected: false,
        mode: 'snapshot',
        apacheServer: serverHeader || undefined,
        message: `Apache respondió con estado HTTP ${response.status} en ${pingUrl.origin}${pingUrl.pathname}.`,
      };
    }

    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      server?: string;
      php?: string;
      mysql?: string;
      error?: string;
    } | null;

    if (!body?.ok) {
      return {
        ok: false,
        connected: false,
        mode: 'snapshot',
        apacheServer: serverHeader || body?.server,
        message: body?.error || 'El endpoint apache_bridge.php no devolvió confirmación válida.',
      };
    }

    const apacheLabel = body.server || serverHeader || 'Apache HTTP';
    const mysqlLabel = body.mysql ? `MySQL ${body.mysql}` : 'MySQL/MariaDB';
    return {
      ok: true,
      connected: true,
      mode: 'direct',
      apacheServer: apacheLabel,
      mysqlVersion: `${apacheLabel} · ${mysqlLabel}`,
      message: `¡Conexión mediante Apache verificada! (${apacheLabel}${body.php ? ` · PHP ${body.php}` : ''} · ${mysqlLabel}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sin respuesta';
    return {
      ok: true,
      connected: false,
      mode: 'snapshot',
      message: `Configuración Apache guardada, pero no hubo respuesta HTTP desde ${resolved.url.origin} (${msg}).`,
    };
  }
}

async function pushSqlViaApacheBridge(
  cfg: PhpMyAdminConfigInternal,
  databaseName: string,
  sql: string
): Promise<{
  pushed: boolean;
  unreachable: boolean;
  apacheServer?: string;
  mysqlVersion?: string;
  errorMessage?: string;
}> {
  const resolved = await resolvePublicApacheFetchUrl(cfg.apacheUrl, cfg.apachePort);
  if (!resolved.safeToFetch) {
    return { pushed: false, unreachable: true };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (cfg.apacheToken) {
    headers['X-BaseCore-Bridge-Token'] = cfg.apacheToken;
  }

  try {
    const response = await fetch(resolved.url.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'sync',
        database: databaseName,
        sql,
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });

    const serverHeader = response.headers.get('server') ?? undefined;
    if (response.status === 401 || response.status === 403) {
      return {
        pushed: false,
        unreachable: false,
        apacheServer: serverHeader,
        errorMessage: 'Token de puente Apache rechazado (401/403). Verifica el token en apache_bridge.php.',
      };
    }

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      server?: string;
      mysql?: string;
      error?: string;
    } | null;

    if (!response.ok || !data?.ok) {
      return {
        pushed: false,
        unreachable: false,
        apacheServer: data?.server || serverHeader,
        errorMessage:
          data?.error || `Apache respondió HTTP ${response.status} al sincronizar la base de datos.`,
      };
    }

    return {
      pushed: true,
      unreachable: false,
      apacheServer: data.server || serverHeader || 'Apache HTTP',
      mysqlVersion: data.mysql,
    };
  } catch (err) {
    return {
      pushed: false,
      unreachable: true,
      errorMessage: err instanceof Error ? err.message : 'Error de red Apache',
    };
  }
}

export async function testPhpMyAdminConnection(overrides?: {
  connectionMode?: ConnectionMode;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  phpMyAdminUrl?: string;
  apacheUrl?: string;
  apachePort?: number;
  apacheToken?: string;
  clearApacheToken?: boolean;
  exportScope?: SqlBackupScope;
  autoExportEnabled?: boolean;
  backgroundSyncEnabled?: boolean;
}): Promise<{
  ok: boolean;
  connected: boolean;
  mode: 'direct' | 'snapshot';
  viaApache?: boolean;
  apacheServer?: string;
  mysqlVersion?: string;
  message: string;
  phpMyAdminUrl: string;
  phpMyAdminImportUrl: string;
  tablesCount: number;
  config: PhpMyAdminConfigPublic;
}> {
  if (overrides) {
    savePhpMyAdminConfig(overrides);
  }
  const cfg = readInternalConfig();
  const tablesCount = getApplicationTables().length;

  if (cfg.connectionMode === 'apache') {
    const apachePing = await pingApacheBridge(cfg);
    return {
      ok: apachePing.ok,
      connected: apachePing.connected,
      mode: apachePing.mode,
      viaApache: true,
      apacheServer: apachePing.apacheServer,
      mysqlVersion: apachePing.mysqlVersion,
      message: apachePing.message,
      phpMyAdminUrl: cfg.phpMyAdminUrl,
      phpMyAdminImportUrl: buildPhpMyAdminImportUrl(cfg.phpMyAdminUrl),
      tablesCount,
      config: getPhpMyAdminConfigPublic(),
    };
  }

  let connection: mysql.Connection | null = null;
  try {
    connection = await mysql.createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.username,
      password: cfg.password,
      connectTimeout: 3500,
    });
    const [rows] = await connection.query('SELECT VERSION() AS version');
    const versionRow = Array.isArray(rows) ? (rows[0] as { version?: string } | undefined) : undefined;
    const mysqlVersion = versionRow?.version ? String(versionRow.version) : 'MySQL/MariaDB';

    return {
      ok: true,
      connected: true,
      mode: 'direct',
      viaApache: false,
      mysqlVersion,
      message: `¡Conexión directa establecida con ${mysqlVersion} en ${cfg.host}:${cfg.port}! Base de datos destino: "${cfg.database}".`,
      phpMyAdminUrl: cfg.phpMyAdminUrl,
      phpMyAdminImportUrl: buildPhpMyAdminImportUrl(cfg.phpMyAdminUrl),
      tablesCount,
      config: getPhpMyAdminConfigPublic(),
    };
  } catch (err) {
    const parsed = formatMysqlConnectionError(err, cfg.host, cfg.port);
    return {
      ok: parsed.unreachable,
      connected: false,
      mode: 'snapshot',
      viaApache: false,
      message: parsed.friendlyMessage,
      phpMyAdminUrl: cfg.phpMyAdminUrl,
      phpMyAdminImportUrl: buildPhpMyAdminImportUrl(cfg.phpMyAdminUrl),
      tablesCount,
      config: getPhpMyAdminConfigPublic(),
    };
  } finally {
    if (connection) {
      await connection.end().catch(() => {});
    }
  }
}

export async function syncDatabasesToPhpMyAdmin(options: {
  actorId: number;
  actorEmail: string;
  reason: string;
  scopeOverride?: SqlBackupScope;
  databaseOverride?: string;
  canUseFullScope?: boolean;
}): Promise<PhpMyAdminSyncResult> {
  const cfg = readInternalConfig();
  const scope: SqlBackupScope =
    options.scopeOverride === 'full' && options.canUseFullScope
      ? 'full'
      : options.scopeOverride === 'business'
        ? 'business'
        : cfg.exportScope === 'full' && options.canUseFullScope
          ? 'full'
          : 'business';

  const databaseName =
    options.databaseOverride && isValidIdentifier(options.databaseOverride)
      ? options.databaseOverride
      : cfg.database;

  const backup = generateSqlBackup({
    dialect: 'mysql',
    scope,
    includeSchema: true,
    includeData: true,
    includeDrop: true,
    wrapTransaction: true,
    databaseName,
    includeCreateDatabase: true,
    exportedBy: options.actorEmail,
  });

  const stamp = backup.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${databaseName}-phpmyadmin-${stamp}.sql`;

  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  fs.writeFileSync(EXPORT_FILE, backup.sql, 'utf8');

  let pushedToMysql = false;
  let viaApache = cfg.connectionMode === 'apache';
  let apacheServer: string | undefined;
  let status: 'pushed' | 'snapshot' | 'error' = 'snapshot';
  let message = `Script SQL generado manualmente para phpMyAdmin (${backup.tablesExported.length} tablas y ${backup.totalRows} registros).`;
  let mysqlVersion: string | undefined;

  if (cfg.connectionMode === 'apache') {
    const pushRes = await pushSqlViaApacheBridge(cfg, databaseName, backup.sql);
    apacheServer = pushRes.apacheServer;
    mysqlVersion = pushRes.mysqlVersion;
    if (pushRes.pushed) {
      pushedToMysql = true;
      status = 'pushed';
      message = `Exportación completada mediante Apache (${apacheServer || 'Apache HTTP'} -> ${databaseName} · ${backup.tablesExported.length} tablas, ${backup.totalRows} registros).`;
    } else if (pushRes.unreachable) {
      status = 'snapshot';
      message = `Script SQL generado (${backup.tablesExported.length} tablas, ${backup.totalRows} registros) listo para Apache / phpMyAdmin.`;
    } else {
      status = 'error';
      message = pushRes.errorMessage || 'Error al sincronizar mediante Apache.';
    }
  } else {
    let connection: mysql.Connection | null = null;
    try {
      connection = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.username,
        password: cfg.password,
        connectTimeout: 3000,
        multipleStatements: true,
      });
      const [vRows] = await connection.query('SELECT VERSION() AS version');
      const vRow = Array.isArray(vRows) ? (vRows[0] as { version?: string } | undefined) : undefined;
      mysqlVersion = vRow?.version ? String(vRow.version) : undefined;

      await connection.query(backup.sql);
      pushedToMysql = true;
      status = 'pushed';
      message = `Exportación completada en MySQL/phpMyAdmin (${cfg.host}:${cfg.port}/${databaseName} · ${backup.tablesExported.length} tablas, ${backup.totalRows} registros).`;
    } catch (err) {
      const parsed = formatMysqlConnectionError(err, cfg.host, cfg.port);
      if (parsed.unreachable) {
        status = 'snapshot';
        message = `Exportación SQL generada (${backup.tablesExported.length} tablas, ${backup.totalRows} registros). Lista para importar en phpMyAdmin.`;
      } else {
        status = 'error';
        message = parsed.friendlyMessage;
      }
    } finally {
      if (connection) {
        await connection.end().catch(() => {});
      }
    }
  }

  setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
  setSetting('phpmyadmin_last_sync_status', status);
  setSetting('phpmyadmin_last_sync_message', message);
  setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
  setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
  setSetting('phpmyadmin_last_sync_filename', filename);

  logAudit(
    options.actorId,
    options.actorEmail,
    viaApache ? 'apache.export' : 'phpmyadmin.export',
    `${databaseName} (${options.reason})`,
    `${status === 'pushed' ? (viaApache ? 'Push vía Apache HTTP' : 'Push directo MySQL') : 'Snapshot SQL'} · ${backup.tablesExported.length} tablas · ${backup.totalRows} registros`
  );

  return {
    ok: status !== 'error',
    pushedToMysql,
    viaApache,
    apacheServer,
    status,
    message,
    sql: backup.sql,
    filename,
    databaseName,
    scope,
    tablesExported: backup.tablesExported,
    tablesCount: backup.tablesExported.length,
    totalRows: backup.totalRows,
    byteSize: backup.byteSize,
    lastSyncAt: backup.generatedAt,
    phpMyAdminUrl: cfg.phpMyAdminUrl,
    phpMyAdminImportUrl: buildPhpMyAdminImportUrl(cfg.phpMyAdminUrl),
    mysqlVersion,
  };
}

let autoPushQueue: Promise<void> = Promise.resolve();
let pendingPushTask: {
  actorId: number;
  actorEmail: string;
  reason: string;
  sql: string;
  databaseName: string;
  tablesCount: number;
  totalRows: number;
  generatedAt: string;
  filename: string;
} | null = null;
let autoPushTimer: ReturnType<typeof setTimeout> | null = null;

function flushAutoPushToMysql() {
  const task = pendingPushTask;
  pendingPushTask = null;
  if (!task) return;

  autoPushQueue = autoPushQueue.then(async () => {
    const cfg = readInternalConfig();
    if (!cfg.autoExportEnabled || isBlockedMetadataHost(cfg.host)) {
      return;
    }

    if (cfg.connectionMode === 'apache') {
      const pushRes = await pushSqlViaApacheBridge(cfg, task.databaseName, task.sql);
      if (pushRes.pushed) {
        const pushedMessage = `Auto-exportación completada mediante Apache (${pushRes.apacheServer || 'Apache HTTP'} -> ${task.databaseName} · ${task.tablesCount} tablas, ${task.totalRows} registros).`;
        setSetting('phpmyadmin_last_sync_at', task.generatedAt);
        setSetting('phpmyadmin_last_sync_status', 'pushed');
        setSetting('phpmyadmin_last_sync_message', pushedMessage);
        setSetting('phpmyadmin_last_sync_tables', String(task.tablesCount));
        setSetting('phpmyadmin_last_sync_rows', String(task.totalRows));
        setSetting('phpmyadmin_last_sync_filename', task.filename);

        logAudit(
          task.actorId,
          task.actorEmail,
          'apache.auto_export',
          `${task.databaseName} (${task.reason})`,
          `Push automático vía Apache · ${task.tablesCount} tablas · ${task.totalRows} registros`
        );
      } else if (!pushRes.unreachable && pushRes.errorMessage) {
        setSetting('phpmyadmin_last_sync_status', 'error');
        setSetting('phpmyadmin_last_sync_message', pushRes.errorMessage);
      }
      return;
    }

    let connection: mysql.Connection | null = null;
    try {
      connection = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.username,
        password: cfg.password,
        connectTimeout: 2500,
        multipleStatements: true,
      });
      await connection.query(task.sql);

      const pushedMessage = `Auto-exportación completada en MySQL/phpMyAdmin (${cfg.host}:${cfg.port}/${task.databaseName} · ${task.tablesCount} tablas, ${task.totalRows} registros).`;
      setSetting('phpmyadmin_last_sync_at', task.generatedAt);
      setSetting('phpmyadmin_last_sync_status', 'pushed');
      setSetting('phpmyadmin_last_sync_message', pushedMessage);
      setSetting('phpmyadmin_last_sync_tables', String(task.tablesCount));
      setSetting('phpmyadmin_last_sync_rows', String(task.totalRows));
      setSetting('phpmyadmin_last_sync_filename', task.filename);

      logAudit(
        task.actorId,
        task.actorEmail,
        'phpmyadmin.auto_export',
        `${task.databaseName} (${task.reason})`,
        `Push automático MySQL · ${task.tablesCount} tablas · ${task.totalRows} registros`
      );
    } catch (err) {
      const parsed = formatMysqlConnectionError(err, cfg.host, cfg.port);
      if (!parsed.unreachable) {
        setSetting('phpmyadmin_last_sync_status', 'error');
        setSetting('phpmyadmin_last_sync_message', parsed.friendlyMessage);
      }
    } finally {
      if (connection) {
        await connection.end().catch(() => {});
      }
    }
  });
}

export function triggerAutoExportToPhpMyAdmin(options: {
  actorId: number;
  actorEmail: string;
  reason: string;
  isRealAdmin?: boolean;
}): {
  enabled: boolean;
  filename: string;
  tablesCount: number;
  totalRows: number;
} | null {
  const cfg = readInternalConfig();
  if (!cfg.autoExportEnabled) {
    return null;
  }

  const scope: SqlBackupScope =
    cfg.exportScope === 'full' && options.isRealAdmin ? 'full' : 'business';
  const databaseName = cfg.database;

  const backup = generateSqlBackup({
    dialect: 'mysql',
    scope,
    includeSchema: true,
    includeData: true,
    includeDrop: true,
    wrapTransaction: true,
    databaseName,
    includeCreateDatabase: true,
    exportedBy: options.actorEmail,
  });

  const stamp = backup.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${databaseName}-phpmyadmin-${stamp}.sql`;

  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  fs.writeFileSync(EXPORT_FILE, backup.sql, 'utf8');

  const snapshotMsg = `Snapshot SQL actualizado automáticamente (${backup.tablesExported.length} tablas, ${backup.totalRows} registros). Listo para ${
    cfg.connectionMode === 'apache' ? 'Apache / phpMyAdmin' : 'MySQL/phpMyAdmin'
  }.`;
  setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
  setSetting('phpmyadmin_last_sync_status', 'snapshot');
  setSetting('phpmyadmin_last_sync_message', snapshotMsg);
  setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
  setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
  setSetting('phpmyadmin_last_sync_filename', filename);

  logAudit(
    options.actorId,
    options.actorEmail,
    cfg.connectionMode === 'apache' ? 'apache.auto_export' : 'phpmyadmin.auto_export',
    `${databaseName} (${options.reason})`,
    `Snapshot SQL · ${backup.tablesExported.length} tablas · ${backup.totalRows} registros`
  );

  pendingPushTask = {
    actorId: options.actorId,
    actorEmail: options.actorEmail,
    reason: options.reason,
    sql: backup.sql,
    databaseName,
    tablesCount: backup.tablesExported.length,
    totalRows: backup.totalRows,
    generatedAt: backup.generatedAt,
    filename,
  };

  if (autoPushTimer) {
    clearTimeout(autoPushTimer);
  }
  autoPushTimer = setTimeout(() => {
    autoPushTimer = null;
    flushAutoPushToMysql();
  }, 150);

  return {
    enabled: true,
    filename,
    tablesCount: backup.tablesExported.length,
    totalRows: backup.totalRows,
  };
}

let bgSyncInterval: ReturnType<typeof setInterval> | null = null;
let bgSyncRunning = false;
let lastBgContentHash = '';
let lastBgTargetKey = '';
let remoteBackoffTicks = 0;

function computeSqlContentHash(sql: string): string {
  const withoutTimestamp = sql.replace(/^-- Generado: .*$/m, '');
  return crypto.createHash('sha256').update(withoutTimestamp).digest('hex');
}

function isLoopbackHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

export async function runBackgroundPhpMyAdminTick(): Promise<void> {
  if (bgSyncRunning) return;
  const cfg = readInternalConfig();
  if (!cfg.backgroundSyncEnabled || isBlockedMetadataHost(cfg.host)) {
    return;
  }

  bgSyncRunning = true;
  try {
    const scope = cfg.exportScope;
    const backup = generateSqlBackup({
      dialect: 'mysql',
      scope,
      includeSchema: true,
      includeData: true,
      includeDrop: true,
      wrapTransaction: true,
      databaseName: cfg.database,
      includeCreateDatabase: true,
      exportedBy: 'background-sync-3s',
    });

    const contentHash = computeSqlContentHash(backup.sql);
    const targetKey =
      cfg.connectionMode === 'apache'
        ? `apache:${cfg.apacheUrl}:${cfg.apachePort}/${cfg.database}/${scope}`
        : `mysql:${cfg.host}:${cfg.port}/${cfg.database}/${scope}`;
    const changed = contentHash !== lastBgContentHash || targetKey !== lastBgTargetKey;

    lastBgCheckAt = new Date().toISOString();
    bgRunsCount += 1;

    if (!changed && cfg.lastSyncStatus === 'pushed') {
      remoteBackoffTicks = 0;
      return;
    }

    if (changed || !fs.existsSync(EXPORT_FILE)) {
      fs.mkdirSync(EXPORT_DIR, { recursive: true });
      fs.writeFileSync(EXPORT_FILE, backup.sql, 'utf8');
    }

    if (cfg.connectionMode === 'apache') {
      if (!changed && remoteBackoffTicks > 0) {
        remoteBackoffTicks -= 1;
        return;
      }

      const stamp = backup.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
      const filename = `${cfg.database}-phpmyadmin-${stamp}.sql`;
      const pushRes = await pushSqlViaApacheBridge(cfg, cfg.database, backup.sql);

      if (pushRes.pushed) {
        const wasPushed = cfg.lastSyncStatus === 'pushed';
        const pushedMsg = `Exportación automática cada 3s completada mediante Apache (${pushRes.apacheServer || 'Apache HTTP'} -> ${cfg.database} · ${backup.tablesExported.length} tablas, ${backup.totalRows} registros).`;
        setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
        setSetting('phpmyadmin_last_sync_status', 'pushed');
        setSetting('phpmyadmin_last_sync_message', pushedMsg);
        setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
        setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
        setSetting('phpmyadmin_last_sync_filename', filename);

        lastBgContentHash = contentHash;
        lastBgTargetKey = targetKey;
        remoteBackoffTicks = 0;

        if (!wasPushed || changed) {
          logAudit(
            0,
            'sistema@basecore',
            'apache.bg_sync',
            `${cfg.database} (${cfg.apacheUrl})`,
            `Push automático 3s vía Apache · ${backup.tablesExported.length} tablas · ${backup.totalRows} registros`
          );
        }
      } else if (pushRes.unreachable) {
        remoteBackoffTicks = 4;
        if (changed || cfg.lastSyncStatus === 'idle' || cfg.lastSyncStatus === 'error') {
          const snapMsg = `Exportación automática cada 3s activa (${backup.tablesExported.length} tablas, ${backup.totalRows} registros). Snapshot SQL listo para Apache / phpMyAdmin.`;
          setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
          setSetting('phpmyadmin_last_sync_status', 'snapshot');
          setSetting('phpmyadmin_last_sync_message', snapMsg);
          setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
          setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
          setSetting('phpmyadmin_last_sync_filename', filename);
        }
        lastBgContentHash = contentHash;
        lastBgTargetKey = targetKey;
      } else {
        setSetting('phpmyadmin_last_sync_status', 'error');
        setSetting('phpmyadmin_last_sync_message', pushRes.errorMessage || 'Error en puente Apache');
        lastBgContentHash = contentHash;
        lastBgTargetKey = targetKey;
      }
      return;
    }

    // Avoid repeatedly hitting unreachable remote IPs every 3s when data didn't change
    if (!changed && !isLoopbackHost(cfg.host) && remoteBackoffTicks > 0) {
      remoteBackoffTicks -= 1;
      return;
    }

    const stamp = backup.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${cfg.database}-phpmyadmin-${stamp}.sql`;

    let connection: mysql.Connection | null = null;
    try {
      connection = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.username,
        password: cfg.password,
        connectTimeout: 2000,
        multipleStatements: true,
      });
      await connection.query(backup.sql);

      const wasPushed = cfg.lastSyncStatus === 'pushed';
      const pushedMsg = `Exportación automática en segundo plano cada 3s completada (${cfg.host}:${cfg.port}/${cfg.database} · ${backup.tablesExported.length} tablas, ${backup.totalRows} registros).`;
      setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
      setSetting('phpmyadmin_last_sync_status', 'pushed');
      setSetting('phpmyadmin_last_sync_message', pushedMsg);
      setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
      setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
      setSetting('phpmyadmin_last_sync_filename', filename);

      lastBgContentHash = contentHash;
      lastBgTargetKey = targetKey;
      remoteBackoffTicks = 0;

      if (!wasPushed || changed) {
        logAudit(
          0,
          'sistema@basecore',
          'phpmyadmin.bg_sync',
          `${cfg.database} (${cfg.host}:${cfg.port})`,
          `Push automático 3s · ${backup.tablesExported.length} tablas · ${backup.totalRows} registros`
        );
      }
    } catch (err) {
      const parsed = formatMysqlConnectionError(err, cfg.host, cfg.port);
      if (parsed.unreachable) {
        if (!isLoopbackHost(cfg.host)) {
          remoteBackoffTicks = 4;
        }
        if (changed || cfg.lastSyncStatus === 'idle' || cfg.lastSyncStatus === 'error') {
          const snapMsg = `Exportación automática cada 3s en segundo plano activa (${backup.tablesExported.length} tablas, ${backup.totalRows} registros). Snapshot SQL listo para phpMyAdmin.`;
          setSetting('phpmyadmin_last_sync_at', backup.generatedAt);
          setSetting('phpmyadmin_last_sync_status', 'snapshot');
          setSetting('phpmyadmin_last_sync_message', snapMsg);
          setSetting('phpmyadmin_last_sync_tables', String(backup.tablesExported.length));
          setSetting('phpmyadmin_last_sync_rows', String(backup.totalRows));
          setSetting('phpmyadmin_last_sync_filename', filename);
        }
        lastBgContentHash = contentHash;
        lastBgTargetKey = targetKey;
      } else {
        setSetting('phpmyadmin_last_sync_status', 'error');
        setSetting('phpmyadmin_last_sync_message', parsed.friendlyMessage);
        lastBgContentHash = contentHash;
        lastBgTargetKey = targetKey;
      }
    } finally {
      if (connection) {
        await connection.end().catch(() => {});
      }
    }
  } finally {
    bgSyncRunning = false;
  }
}

export function startPhpMyAdminBackgroundSync(): void {
  if (bgSyncInterval) return;
  void runBackgroundPhpMyAdminTick();
  bgSyncInterval = setInterval(() => {
    void runBackgroundPhpMyAdminTick();
  }, 3000);
}

export function stopPhpMyAdminBackgroundSync(): void {
  if (bgSyncInterval) {
    clearInterval(bgSyncInterval);
    bgSyncInterval = null;
  }
}

export function getLatestExportFile(allowFullScope = false): {
  exists: boolean;
  sql: string;
  filename: string;
  lastSyncAt: string | null;
} {
  const cfg = readInternalConfig();
  if (fs.existsSync(EXPORT_FILE) && (allowFullScope || cfg.exportScope !== 'full')) {
    const sql = fs.readFileSync(EXPORT_FILE, 'utf8');
    return {
      exists: true,
      sql,
      filename: cfg.lastSyncFilename || `${cfg.database}-phpmyadmin.sql`,
      lastSyncAt: cfg.lastSyncAt,
    };
  }
  const backup = generateSqlBackup({
    dialect: 'mysql',
    scope: allowFullScope ? cfg.exportScope : 'business',
    includeSchema: true,
    includeData: true,
    includeDrop: true,
    wrapTransaction: true,
    databaseName: cfg.database,
    includeCreateDatabase: true,
  });
  return {
    exists: true,
    sql: backup.sql,
    filename: `${cfg.database}-phpmyadmin.sql`,
    lastSyncAt: backup.generatedAt,
  };
}

export function buildApacheBridgePhpScript(): string {
  const cfg = readInternalConfig();
  const safeHost = cfg.host.replace(/'/g, '');
  const safeDb = cfg.database.replace(/[^a-zA-Z0-9_]/g, '') || 'basecore_db';
  const safeUser = cfg.username.replace(/'/g, '');

  return `<?php
declare(strict_types=1);

/**
 * BaseCore Apache Bridge (apache_bridge.php)
 * Colocar en Apache htdocs (ej. C:\\xampp\\htdocs\\basecore\\apache_bridge.php)
 */

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

// Define un token secreto propio mediante variable de entorno o reemplaza este valor antes de publicar:
$expectedToken = getenv('BASECORE_APACHE_TOKEN') ?: '';

if ($expectedToken !== '') {
    $providedToken = (string)($_SERVER['HTTP_X_BASECORE_BRIDGE_TOKEN'] ?? '');
    if ($providedToken === '' || !hash_equals($expectedToken, $providedToken)) {
        http_response_code(401);
        echo json_encode(['ok' => false, 'error' => 'Token de puente Apache inválido.'], JSON_UNESCAPED_UNICODE);
        exit;
    }
}

$dbHost = '${safeHost}';
$dbPort = ${cfg.port};
$dbName = '${safeDb}';
$dbUser = '${safeUser}';
$dbPass = getenv('BASECORE_MYSQL_PASSWORD') ?: '';

try {
    $pdo = new PDO(
        "mysql:host={$dbHost};port={$dbPort};charset=utf8mb4",
        $dbUser,
        $dbPass,
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]
    );
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode([
        'ok' => false,
        'error' => 'No se pudo conectar a MySQL local desde Apache.',
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$action = (string)($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET' && ($action === '' || $action === 'ping')) {
    $mysqlVersion = (string)$pdo->query('SELECT VERSION()')->fetchColumn();
    echo json_encode([
        'ok' => true,
        'server' => $_SERVER['SERVER_SOFTWARE'] ?? 'Apache HTTP',
        'php' => PHP_VERSION,
        'mysql' => $mysqlVersion,
        'database' => $dbName,
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($method === 'POST') {
    $raw = (string)file_get_contents('php://input');
    $payload = json_decode($raw, true);
    $sql = is_array($payload) ? (string)($payload['sql'] ?? '') : '';

    if (trim($sql) === '') {
        http_response_code(422);
        echo json_encode(['ok' => false, 'error' => 'Script SQL vacío.'], JSON_UNESCAPED_UNICODE);
        exit;
    }

    try {
        $pdo->exec($sql);
        $mysqlVersion = (string)$pdo->query('SELECT VERSION()')->fetchColumn();
        echo json_encode([
            'ok' => true,
            'server' => $_SERVER['SERVER_SOFTWARE'] ?? 'Apache HTTP',
            'mysql' => $mysqlVersion,
            'message' => 'Base de datos sincronizada mediante Apache.',
        ], JSON_UNESCAPED_UNICODE);
        exit;
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode([
            'ok' => false,
            'error' => 'Error al ejecutar SQL en MySQL vía Apache.',
        ], JSON_UNESCAPED_UNICODE);
        exit;
    }
}

http_response_code(405);
echo json_encode(['ok' => false, 'error' => 'Método no permitido.'], JSON_UNESCAPED_UNICODE);
`;
}
