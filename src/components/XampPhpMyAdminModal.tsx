import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Globe,
  RefreshCw,
  Save,
  Server,
  Terminal,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, downloadProtectedFile } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { PhpMyAdminConfig, PhpMyAdminSyncResult, SqlBackupScope } from '../types';

interface XampPhpMyAdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  token: string | null;
  isAdmin?: boolean;
  onConfigUpdated?: (config: PhpMyAdminConfig) => void;
}

export function XampPhpMyAdminModal({
  isOpen,
  onClose,
  token,
  isAdmin = false,
  onConfigUpdated,
}: XampPhpMyAdminModalProps) {
  const [connectionMode, setConnectionMode] = useState<'mysql' | 'apache'>('mysql');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('3306');
  const [database, setDatabase] = useState('basecore_db');
  const [username, setUsername] = useState('root');
  const [password, setPassword] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [clearPassword, setClearPassword] = useState(false);
  const [phpMyAdminUrl, setPhpMyAdminUrl] = useState('http://localhost/phpmyadmin/');

  // Parámetros Apache HTTP Bridge
  const [apacheUrl, setApacheUrl] = useState('http://localhost/basecore/apache_bridge.php');
  const [apachePort, setApachePort] = useState('80');
  const [apacheToken, setApacheToken] = useState('');
  const [hasApacheToken, setHasApacheToken] = useState(false);
  const [clearApacheToken, setClearApacheToken] = useState(false);
  const [apacheSnippetTab, setApacheSnippetTab] = useState<'bridge' | 'htaccess' | 'vhost'>('bridge');
  const [downloadingBridge, setDownloadingBridge] = useState(false);

  const [exportScope, setExportScope] = useState<SqlBackupScope>('business');
  const [autoExportEnabled, setAutoExportEnabled] = useState(true);
  const [backgroundSyncEnabled, setBackgroundSyncEnabled] = useState(true);

  const [configMeta, setConfigMeta] = useState<PhpMyAdminConfig | null>(null);
  const [tablesCount, setTablesCount] = useState<number>(0);
  const [loadingConfig, setLoadingConfig] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [downloadingLatest, setDownloadingLatest] = useState(false);

  const [testResult, setTestResult] = useState<{
    ok: boolean;
    connected?: boolean;
    mode?: 'direct' | 'snapshot';
    message: string;
    phpMyAdminUrl?: string;
  } | null>(null);
  const [syncResult, setSyncResult] = useState<PhpMyAdminSyncResult | null>(null);

  useEffect(() => {
    if (!isOpen || !token) return;
    let active = true;
    setLoadingConfig(true);
    setTestResult(null);
    setSyncResult(null);

    apiRequest<{ config: PhpMyAdminConfig; tablesCount: number }>('/api/xampp/connection', { token })
      .then((res) => {
        if (!active) return;
        const c = res.config;
        setConfigMeta(c);
        setTablesCount(res.tablesCount);
        setConnectionMode(c.connectionMode === 'apache' ? 'apache' : 'mysql');
        setHost(c.host);
        setPort(String(c.port));
        setDatabase(c.database);
        setUsername(c.username);
        setHasPassword(c.hasPassword);
        setPassword('');
        setClearPassword(false);
        setPhpMyAdminUrl(c.phpMyAdminUrl);
        setApacheUrl(c.apacheUrl || 'http://localhost/basecore/apache_bridge.php');
        setApachePort(String(c.apachePort ?? 80));
        setHasApacheToken(Boolean(c.hasApacheToken));
        setApacheToken('');
        setClearApacheToken(false);
        setExportScope(c.exportScope);
        setAutoExportEnabled(c.autoExportEnabled !== false);
        setBackgroundSyncEnabled(c.backgroundSyncEnabled !== false);
        onConfigUpdated?.(c);
      })
      .catch(() => {
        // fallback to defaults
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });

    const pollInterval = setInterval(() => {
      if (!active) return;
      apiRequest<{ config: PhpMyAdminConfig; tablesCount: number }>('/api/xampp/connection', { token })
        .then((res) => {
          if (!active) return;
          setConfigMeta(res.config);
          setTablesCount(res.tablesCount);
          onConfigUpdated?.(res.config);
        })
        .catch(() => {
          // ignore transient poll errors
        });
    }, 3000);

    return () => {
      active = false;
      clearInterval(pollInterval);
    };
  }, [isOpen, token]);

  if (!isOpen) return null;

  const safeDb = database.trim() || 'basecore_db';
  const safeHost = host.trim() || '127.0.0.1';
  const safePort = port.trim() || '3306';
  const safeUser = username.trim() || 'root';
  const safeApachePort = apachePort.trim() || '80';

  const dbConfigCode = `<?php
// Conexión automática XAMPP MySQL / MariaDB para BaseCore PHP
$host = '${safeHost}';
$port = '${safePort}';
$dbname = '${safeDb}';
$username = '${safeUser}';
$password = '${password ? '********' : ''}';

try {
    $pdo = new PDO("mysql:host=$host;port=$port;dbname=$dbname;charset=utf8mb4", $username, $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
} catch (PDOException $e) {
    die("Error de conexión: " . $e->getMessage());
}
?>`;

  const apacheBridgePreview = `<?php
// Puente Apache -> MySQL local para BaseCore (htdocs/basecore/apache_bridge.php)
header('Content-Type: application/json; charset=utf-8');
$expectedToken = getenv('BASECORE_APACHE_TOKEN') ?: '';
if ($expectedToken !== '') {
    $provided = (string)($_SERVER['HTTP_X_BASECORE_BRIDGE_TOKEN'] ?? '');
    if ($provided === '' || !hash_equals($expectedToken, $provided)) {
        http_response_code(401);
        exit(json_encode(['ok' => false, 'error' => 'Token inválido']));
    }
}
$pdo = new PDO('mysql:host=${safeHost};port=${safePort};charset=utf8mb4', '${safeUser}', getenv('BASECORE_MYSQL_PASSWORD') ?: '', [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
]);
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET') {
    exit(json_encode(['ok' => true, 'server' => $_SERVER['SERVER_SOFTWARE'] ?? 'Apache', 'php' => PHP_VERSION, 'mysql' => $pdo->query('SELECT VERSION()')->fetchColumn()]));
}
$data = json_decode((string)file_get_contents('php://input'), true);
$pdo->exec((string)($data['sql'] ?? ''));
echo json_encode(['ok' => true, 'server' => $_SERVER['SERVER_SOFTWARE'] ?? 'Apache']);`;

  const apacheHtaccessCode = `<IfModule mod_rewrite.c>
    RewriteEngine On
    RewriteCond %{HTTP:Authorization} .
    RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]
</IfModule>

<IfModule mod_headers.c>
    Header always set X-Content-Type-Options "nosniff"
    Header always set Referrer-Policy "strict-origin-when-cross-origin"
</IfModule>

Options -Indexes`;

  const apacheVhostCode = `<VirtualHost *:${safeApachePort}>
    ServerName basecore.local
    DocumentRoot "C:/xampp/htdocs/basecore"

    <Directory "C:/xampp/htdocs/basecore">
        AllowOverride All
        Require all granted
    </Directory>

    # Proxy opcional hacia BaseCore API:
    # ProxyPreserveHost On
    # ProxyPass "/api" "http://127.0.0.1:3000/api"
    # ProxyPassReverse "/api" "http://127.0.0.1:3000/api"
</VirtualHost>`;

  async function copyText(text: string, key: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  }

  function buildConfigPayload() {
    return {
      connectionMode,
      host: host.trim() || '127.0.0.1',
      port: Number(port) || 3306,
      database: database.trim() || 'basecore_db',
      username: username.trim() || 'root',
      ...(password ? { password } : {}),
      ...(clearPassword ? { clearPassword: true } : {}),
      phpMyAdminUrl: phpMyAdminUrl.trim() || 'http://localhost/phpmyadmin/',
      apacheUrl: apacheUrl.trim() || 'http://localhost/basecore/apache_bridge.php',
      apachePort: Number(apachePort) || 80,
      ...(apacheToken ? { apacheToken } : {}),
      ...(clearApacheToken ? { clearApacheToken: true } : {}),
      exportScope: isAdmin ? exportScope : 'business',
      autoExportEnabled,
      backgroundSyncEnabled,
    };
  }

  async function handleSaveConfig() {
    if (!token) return;
    setSaving(true);
    setTestResult(null);
    try {
      const res = await apiRequest<{ ok: boolean; config: PhpMyAdminConfig }>('/api/xampp/connection', {
        method: 'PUT',
        token,
        body: buildConfigPayload(),
      });
      setConfigMeta(res.config);
      setHasPassword(res.config.hasPassword);
      setHasApacheToken(Boolean(res.config.hasApacheToken));
      setPassword('');
      setApacheToken('');
      setClearPassword(false);
      setClearApacheToken(false);
      onConfigUpdated?.(res.config);
      setTestResult({
        ok: true,
        message:
          res.config.connectionMode === 'apache'
            ? `Configuración Apache guardada (${res.config.apacheUrl}).`
            : `Configuración guardada (${res.config.host}:${res.config.port}/${res.config.database}).`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'No se pudo guardar la configuración.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      if (!token) {
        throw new Error('Sesión requerida para probar la conexión.');
      }
      const data = await apiRequest<{
        ok: boolean;
        connected: boolean;
        mode: 'direct' | 'snapshot';
        mysqlVersion?: string;
        message: string;
        phpMyAdminUrl: string;
        tablesCount: number;
        config: PhpMyAdminConfig;
      }>('/api/xampp/test-connection', {
        method: 'POST',
        token,
        body: buildConfigPayload(),
      });
      setConfigMeta(data.config);
      setTablesCount(data.tablesCount);
      setHasPassword(data.config.hasPassword);
      setHasApacheToken(Boolean(data.config.hasApacheToken));
      setPassword('');
      setApacheToken('');
      setClearPassword(false);
      setClearApacheToken(false);
      onConfigUpdated?.(data.config);
      setTestResult({
        ok: data.ok,
        connected: data.connected,
        mode: data.mode,
        message: data.message,
        phpMyAdminUrl: data.phpMyAdminUrl || phpMyAdminUrl,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'No se pudo verificar la conexión con Apache / phpMyAdmin.',
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleSyncNow() {
    if (!token) return;
    setSyncingNow(true);
    setTestResult(null);
    try {
      await apiRequest('/api/xampp/connection', {
        method: 'PUT',
        token,
        body: buildConfigPayload(),
      });
      const data = await apiRequest<PhpMyAdminSyncResult>('/api/xampp/sync-now', {
        method: 'POST',
        token,
        body: {
          scope: isAdmin ? exportScope : 'business',
          databaseName: database.trim() || 'basecore_db',
        },
      });
      setSyncResult(data);
      const updated = await apiRequest<{ config: PhpMyAdminConfig; tablesCount: number }>(
        '/api/xampp/connection',
        { token }
      );
      setConfigMeta(updated.config);
      setTablesCount(updated.tablesCount);
      onConfigUpdated?.(updated.config);

      if (!data.pushedToMysql && data.sql) {
        const blob = new Blob([data.sql], { type: 'application/sql;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'No se pudo exportar las bases de datos a Apache / phpMyAdmin.',
      });
    } finally {
      setSyncingNow(false);
    }
  }

  async function handleDownloadLatestExport() {
    if (!token) return;
    setDownloadingLatest(true);
    try {
      const filename =
        configMeta?.lastSyncFilename || `${database.trim() || 'basecore_db'}-phpmyadmin.sql`;
      await downloadProtectedFile('/api/xampp/export.sql', filename, token);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'No se pudo descargar el archivo SQL.',
      });
    } finally {
      setDownloadingLatest(false);
    }
  }

  async function handleDownloadApacheBridge() {
    if (!token) return;
    setDownloadingBridge(true);
    try {
      await downloadProtectedFile('/api/xampp/apache-bridge.php', 'apache_bridge.php', token);
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error ? err.message : 'No se pudo descargar el script apache_bridge.php.',
      });
    } finally {
      setDownloadingBridge(false);
    }
  }

  function downloadTextAsset(content: string, filename: string) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadConfigFile() {
    const phpCode = `<?php
// Conexión XAMPP MySQL / MariaDB para BaseCore PHP
$host = '${safeHost}';
$port = '${safePort}';
$dbname = '${safeDb}';
$username = '${safeUser}';
$password = ''; // Completa tu contraseña local si aplica

try {
    $pdo = new PDO("mysql:host=$host;port=$port;dbname=$dbname;charset=utf8mb4", $username, $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    echo "Conexión exitosa con MySQL.";
} catch (PDOException $e) {
    die("Error de conexión: " . $e->getMessage());
}
?>`;
    downloadTextAsset(phpCode, 'xampp_db_config.php');
  }

  const normalizedImportUrl = `${phpMyAdminUrl.replace(/\/+$/, '')}/index.php?route=/server/import`;

  const currentApacheSnippet =
    apacheSnippetTab === 'bridge'
      ? apacheBridgePreview
      : apacheSnippetTab === 'htaccess'
        ? apacheHtaccessCode
        : apacheVhostCode;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl flex flex-col max-h-[92vh] overflow-hidden border border-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-100 text-orange-600 shrink-0">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                Conexión con Apache, XAMPP y phpMyAdmin
              </h2>
              <p className="text-xs text-slate-500">
                Sincroniza automáticamente tus tablas mediante Apache HTTP o conexión directa MySQL
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 transition-colors cursor-pointer"
            aria-label="Cerrar modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {loadingConfig && <div className="h-16 rounded-xl bg-slate-100 animate-pulse" />}

          {/* Quick Actions & Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <a
              href={normalizedImportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between p-3.5 rounded-xl border border-orange-200 bg-orange-50/60 hover:bg-orange-50 transition-all group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 rounded-lg bg-orange-500 text-white shadow-xs shrink-0">
                  <Database className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-semibold text-slate-900 text-xs sm:text-sm group-hover:text-orange-700">
                    Abrir phpMyAdmin
                  </h3>
                  <p className="text-[11px] text-slate-500 truncate">{phpMyAdminUrl}</p>
                </div>
              </div>
              <ExternalLink className="h-4 w-4 text-orange-600 shrink-0" />
            </a>

            <div className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-lg bg-emerald-600 text-white shadow-xs shrink-0">
                  <Zap className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-semibold text-slate-900 text-xs sm:text-sm">
                    Exportar todo ahora
                  </h3>
                  <p className="text-[11px] text-slate-500 truncate">
                    {tablesCount} tabla(s) ·{' '}
                    {configMeta?.backgroundSyncEnabled !== false
                      ? 'Auto 3s activo'
                      : 'Segundo plano pausado'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSyncNow}
                disabled={syncingNow || testing}
                className="px-3 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {syncingNow ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{syncingNow ? 'Exportando...' : 'Exportar ahora'}</span>
              </button>
            </div>
          </div>

          {/* Feedback messages */}
          {testResult && (
            <div
              role="status"
              className={`p-3.5 rounded-xl border flex items-start gap-2.5 text-xs ${
                testResult.connected
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : testResult.ok
                    ? 'bg-blue-50 border-blue-200 text-blue-900'
                    : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
              )}
              <div className="leading-relaxed font-medium">{testResult.message}</div>
            </div>
          )}

          {syncResult && (
            <div
              role="status"
              className={`p-3.5 rounded-xl border space-y-2 text-xs ${
                syncResult.pushedToMysql
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : syncResult.ok
                    ? 'bg-orange-50 border-orange-200 text-orange-950'
                    : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="font-medium leading-relaxed">{syncResult.message}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                  {syncResult.tablesCount} tablas
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                  {syncResult.totalRows} registros
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                  {syncResult.filename}
                </span>
              </div>
            </div>
          )}

          {/* Last export & background sync status */}
          {(configMeta?.lastSyncAt || configMeta?.lastBgCheckAt) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-800 flex flex-wrap items-center gap-2">
                  <span>
                    Última exportación:{' '}
                    <span className="font-mono font-normal text-slate-600">
                      {configMeta.lastSyncAt
                        ? new Date(configMeta.lastSyncAt).toLocaleString('es-ES')
                        : 'En preparación...'}
                    </span>
                  </span>
                  {configMeta.backgroundSyncEnabled && (
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-medium">
                      Auto 3s activo
                    </span>
                  )}
                </div>
                <div className="text-slate-600">
                  {configMeta.lastSyncMessage ||
                    `${configMeta.lastSyncTablesCount} tablas · ${configMeta.lastSyncRowsCount} registros`}
                </div>
                {configMeta.lastBgCheckAt && (
                  <div className="text-[11px] text-slate-500">
                    Última ejecución en segundo plano:{' '}
                    <span className="font-mono">
                      {new Date(configMeta.lastBgCheckAt).toLocaleTimeString('es-ES')}
                    </span>
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={downloadingLatest}
                onClick={handleDownloadLatestExport}
                className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{downloadingLatest ? 'Descargando...' : 'Descargar .sql'}</span>
              </button>
            </div>
          )}

          {/* Mode Selector + Parameters Form */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-4 bg-slate-50/50">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Modo y Parámetros de Conexión
              </span>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    connectionMode === 'apache'
                      ? `Modo: Apache HTTP\nApache URL: ${apacheUrl}\nPuerto Apache: ${apachePort}\nDatabase: ${database}\nphpMyAdmin: ${phpMyAdminUrl}`
                      : `Modo: MySQL Directo\nHost: ${host}\nPort: ${port}\nDatabase: ${database}\nUser: ${username}\nphpMyAdmin: ${phpMyAdminUrl}`,
                    'params'
                  )
                }
                className="text-xs font-medium text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'params' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedKey === 'params' ? 'Copiado' : 'Copiar parámetros'}</span>
              </button>
            </div>

            {/* Selector MySQL Directo vs Mediante Apache */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setConnectionMode('apache');
                  setTestResult(null);
                }}
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer flex items-start gap-2.5 ${
                  connectionMode === 'apache'
                    ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <Globe
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    connectionMode === 'apache' ? 'text-blue-700' : 'text-slate-400'
                  }`}
                />
                <div>
                  <div className="text-xs font-semibold">Mediante Apache (HTTP / Bridge)</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Conecta vía servidor web Apache (puerto 80/443) y puente PHP sin abrir MySQL al exterior.
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setConnectionMode('mysql');
                  setTestResult(null);
                }}
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer flex items-start gap-2.5 ${
                  connectionMode === 'mysql'
                    ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <Database
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    connectionMode === 'mysql' ? 'text-blue-700' : 'text-slate-400'
                  }`}
                />
                <div>
                  <div className="text-xs font-semibold">Conexión MySQL directa (TCP)</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Conexión TCP directa al motor MySQL / MariaDB en el puerto 3306.
                  </div>
                </div>
              </button>
            </div>

            {connectionMode === 'apache' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">
                    URL del puente Apache (apache_bridge.php)
                  </label>
                  <input
                    type="url"
                    value={apacheUrl}
                    onChange={(e) => setApacheUrl(e.target.value)}
                    placeholder="https://tu-servidor.com/basecore/apache_bridge.php o http://localhost/basecore/apache_bridge.php"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Puerto Apache</label>
                  <input
                    type="text"
                    value={apachePort}
                    onChange={(e) => setApachePort(e.target.value)}
                    placeholder="80 o 443"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Token de puente Apache{' '}
                    {hasApacheToken && !clearApacheToken ? '(guardado)' : '(recomendado)'}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={apacheToken}
                      onChange={(e) => {
                        setApacheToken(e.target.value);
                        setClearApacheToken(false);
                      }}
                      placeholder={
                        hasApacheToken && !clearApacheToken
                          ? '••••••••'
                          : 'Token secreto X-BaseCore-Bridge-Token'
                      }
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                    />
                    {hasApacheToken && !clearApacheToken && (
                      <button
                        type="button"
                        onClick={() => {
                          setClearApacheToken(true);
                          setApacheToken('');
                        }}
                        className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] text-slate-700 whitespace-nowrap cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Base de Datos destino
                  </label>
                  <input
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder="basecore_db"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    URL de phpMyAdmin (Apache)
                  </label>
                  <input
                    type="url"
                    value={phpMyAdminUrl}
                    onChange={(e) => setPhpMyAdminUrl(e.target.value)}
                    placeholder="http://localhost/phpmyadmin/"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Host / Servidor MySQL
                  </label>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="127.0.0.1 o host remoto"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Puerto MySQL</label>
                  <input
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="3306"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Base de Datos destino
                  </label>
                  <input
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder="basecore_db"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Usuario MySQL</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="root"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Contraseña MySQL {hasPassword && !clearPassword ? '(guardada)' : '(opcional)'}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setClearPassword(false);
                      }}
                      placeholder={
                        hasPassword && !clearPassword ? '••••••••' : 'Vacío por defecto en XAMPP'
                      }
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                    />
                    {hasPassword && !clearPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          setClearPassword(true);
                          setPassword('');
                        }}
                        className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] text-slate-700 whitespace-nowrap cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">URL de phpMyAdmin</label>
                  <input
                    type="url"
                    value={phpMyAdminUrl}
                    onChange={(e) => setPhpMyAdminUrl(e.target.value)}
                    placeholder="http://localhost/phpmyadmin/"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-slate-800"
                  />
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 space-y-3">
              <label className="flex items-start gap-2.5 p-3 rounded-lg border border-emerald-200 bg-emerald-50/50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={backgroundSyncEnabled}
                  onChange={async (e) => {
                    const nextVal = e.target.checked;
                    setBackgroundSyncEnabled(nextVal);
                    if (token) {
                      try {
                        const res = await apiRequest<{ ok: boolean; config: PhpMyAdminConfig }>(
                          '/api/xampp/connection',
                          {
                            method: 'PUT',
                            token,
                            body: { backgroundSyncEnabled: nextVal },
                          }
                        );
                        setConfigMeta(res.config);
                        onConfigUpdated?.(res.config);
                      } catch {
                        // keep local toggle; user can still save
                      }
                    }
                  }}
                  className="mt-0.5 rounded border-slate-300 text-blue-700"
                />
                <span className="text-xs leading-relaxed">
                  <span className="block font-semibold text-slate-900">
                    Ejecutar &ldquo;Exportar todo&rdquo; cada 3 segundos en segundo plano
                  </span>
                  <span className="block text-slate-600">
                    Comprueba y exporta automáticamente en segundo plano cada 3 segundos hacia{' '}
                    {connectionMode === 'apache' ? 'Apache / MySQL' : 'MySQL/phpMyAdmin'} sin
                    interrumpir tu trabajo.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 bg-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoExportEnabled}
                  onChange={(e) => setAutoExportEnabled(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-700"
                />
                <span className="text-xs leading-relaxed">
                  <span className="block font-semibold text-slate-900">
                    Exportación inmediata al modificar tablas o registros
                  </span>
                  <span className="block text-slate-500">
                    Cada vez que crees, edites o elimines tablas, columnas o registros, se actualiza
                    el archivo SQL de inmediato.
                  </span>
                </span>
              </label>

              {isAdmin && (
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-medium text-slate-700">Alcance de exportación:</span>
                  <select
                    value={exportScope}
                    onChange={(e) =>
                      setExportScope(e.target.value === 'full' ? 'full' : 'business')
                    }
                    className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                  >
                    <option value="business">Tablas creadas y de negocio</option>
                    <option value="full">Proyecto completo (sistema + tablas creadas)</option>
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Apache Bridge & Config Files OR PHP PDO Snippet */}
          {connectionMode === 'apache' ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                  {(
                    [
                      ['bridge', 'apache_bridge.php'],
                      ['htaccess', '.htaccess'],
                      ['vhost', 'httpd-vhosts.conf'],
                    ] as const
                  ).map(([tabKey, label]) => (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setApacheSnippetTab(tabKey)}
                      className={`h-7 px-2.5 rounded-md font-mono text-[11px] font-medium cursor-pointer transition-colors ${
                        apacheSnippetTab === tabKey
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => copyText(currentApacheSnippet, `apache-${apacheSnippetTab}`)}
                    className="text-xs font-medium text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === `apache-${apacheSnippetTab}` ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKey === `apache-${apacheSnippetTab}` ? 'Copiado' : 'Copiar'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={downloadingBridge}
                    onClick={() => {
                      if (apacheSnippetTab === 'bridge') {
                        void handleDownloadApacheBridge();
                      } else if (apacheSnippetTab === 'htaccess') {
                        downloadTextAsset(apacheHtaccessCode, '.htaccess');
                      } else {
                        downloadTextAsset(apacheVhostCode, 'httpd-vhosts.conf');
                      }
                    }}
                    className="text-xs font-medium text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>
                      {apacheSnippetTab === 'bridge'
                        ? downloadingBridge
                          ? 'Descargando...'
                          : 'Descargar apache_bridge.php'
                        : apacheSnippetTab === 'htaccess'
                          ? 'Descargar .htaccess'
                          : 'Descargar VirtualHost'}
                    </span>
                  </button>
                </div>
              </div>
              <pre className="p-3.5 rounded-xl bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto max-h-44 border border-slate-800">
                {currentApacheSnippet}
              </pre>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Código PHP PDO para XAMPP
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => copyText(dbConfigCode, 'snippet')}
                    className="text-xs font-medium text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'snippet' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedKey === 'snippet' ? 'Copiado' : 'Copiar código'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={downloadConfigFile}
                    className="text-xs font-medium text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Descargar config.php</span>
                  </button>
                </div>
              </div>
              <pre className="p-3.5 rounded-xl bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto max-h-40 border border-slate-800">
                {dbConfigCode}
              </pre>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200 px-6 py-4 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing || saving}
              className="h-9 px-4 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {testing ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Terminal className="h-3.5 w-3.5" />
              )}
              <span>
                {testing
                  ? 'Probando...'
                  : connectionMode === 'apache'
                    ? 'Guardar y Probar Apache'
                    : 'Guardar y Probar Conexión'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={saving || testing}
              className="h-9 px-3.5 border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Guardando...' : 'Solo guardar'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg hover:bg-slate-300 transition-colors cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
