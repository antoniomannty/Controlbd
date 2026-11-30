import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  DatabaseBackup,
  Download,
  Eye,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { apiRequest, downloadProtectedFilePost } from '../lib/api';
import {
  AuthUser,
  BackupInterval,
  SqlBackupDialect,
  SqlBackupPreview,
  SqlBackupScope,
  SqlBackupStatus,
} from '../types';

interface SqlBackupPanelProps {
  token: string;
  user: AuthUser;
  onBackupCompleted?: () => void;
}

const INTERVAL_LABELS: Record<BackupInterval, string> = {
  manual: 'Manual (desactivado)',
  daily: 'Diaria (cada 24 h)',
  weekly: 'Semanal (cada 7 días)',
  monthly: 'Mensual (cada 30 días)',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Sin registros';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('es-ES', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SqlBackupPanel({ token, user, onBackupCompleted }: SqlBackupPanelProps) {
  const [status, setStatus] = useState<SqlBackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [scope, setScope] = useState<SqlBackupScope>('business');
  const [dialect, setDialect] = useState<SqlBackupDialect>('sqlite');
  const [includeSchema, setIncludeSchema] = useState(true);
  const [includeData, setIncludeData] = useState(true);
  const [includeDrop, setIncludeDrop] = useState(false);
  const [wrapTransaction, setWrapTransaction] = useState(true);

  const [useAllTables, setUseAllTables] = useState(true);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);

  const [savingInterval, setSavingInterval] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState<SqlBackupPreview | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [automationOs, setAutomationOs] = useState<'unix' | 'windows'>('unix');
  const [copiedAutomation, setCopiedAutomation] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<SqlBackupStatus>('/api/db/backup/status', { token });
      setStatus(data);
      setScope(data.canExportFull ? 'full' : 'business');
      const allAvailable = [
        ...(data.canExportFull ? data.systemTables : []),
        ...data.applicationTables.map((t) => t.name),
      ];
      setSelectedTables(allAvailable);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el estado de respaldos.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const availableTablesForScope = useMemo(() => {
    if (!status) return [];
    const appItems = status.applicationTables.map((t) => ({
      name: t.name,
      rowCount: t.rowCount as number | null,
      isSystem: false,
    }));
    if (scope === 'full' && status.canExportFull) {
      const sysItems = status.systemTables.map((name) => ({
        name,
        rowCount: null as number | null,
        isSystem: true,
      }));
      return [...sysItems, ...appItems];
    }
    return appItems;
  }, [status, scope]);

  function handleChangeScope(nextScope: SqlBackupScope) {
    setScope(nextScope);
    setPreview(null);
    if (status) {
      const nextList =
        nextScope === 'full' && status.canExportFull
          ? [...status.systemTables, ...status.applicationTables.map((t) => t.name)]
          : status.applicationTables.map((t) => t.name);
      setSelectedTables(nextList);
    }
  }

  function toggleTableSelection(tableName: string) {
    setSelectedTables((prev) =>
      prev.includes(tableName) ? prev.filter((t) => t !== tableName) : [...prev, tableName]
    );
  }

  async function handleIntervalChange(nextInterval: BackupInterval) {
    setSavingInterval(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/db/backup/schedule', {
        method: 'PATCH',
        token,
        body: { interval: nextInterval },
      });
      setNotice(`Periodicidad de respaldo actualizada a: ${INTERVAL_LABELS[nextInterval]}.`);
      await loadStatus();
      onBackupCompleted?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la periodicidad.');
    } finally {
      setSavingInterval(false);
    }
  }

  function buildPayload(isPreview: boolean) {
    const tablesToSend = useAllTables ? undefined : selectedTables;
    return {
      dialect,
      scope,
      tables: tablesToSend,
      includeSchema,
      includeData,
      includeDrop,
      wrapTransaction,
      preview: isPreview,
    };
  }

  async function handleDownloadBackup() {
    if (!includeSchema && !includeData) {
      setError('Selecciona al menos estructura (CREATE TABLE) o datos (INSERT INTO).');
      return;
    }
    if (!useAllTables && selectedTables.length === 0) {
      setError('Selecciona al menos una tabla para exportar.');
      return;
    }
    setDownloading(true);
    setError(null);
    setNotice(null);
    try {
      const fallbackName = `basecore-respaldo-${scope}-${dialect}.sql`;
      const result = await downloadProtectedFilePost(
        '/api/db/backup/sql',
        buildPayload(false),
        fallbackName,
        token
      );
      setNotice(
        `Respaldo "${result.filename}" descargado correctamente${
          result.checksum ? ` (SHA-256: ${result.checksum.slice(0, 12)})` : ''
        }.`
      );
      await loadStatus();
      onBackupCompleted?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo generar el respaldo SQL.');
    } finally {
      setDownloading(false);
    }
  }

  async function handleGeneratePreview() {
    if (!includeSchema && !includeData) {
      setError('Selecciona al menos estructura (CREATE TABLE) o datos (INSERT INTO).');
      return;
    }
    if (!useAllTables && selectedTables.length === 0) {
      setError('Selecciona al menos una tabla para previsualizar.');
      return;
    }
    setLoadingPreview(true);
    setError(null);
    try {
      const data = await apiRequest<SqlBackupPreview>('/api/db/backup/sql', {
        method: 'POST',
        token,
        body: buildPayload(true),
      });
      setPreview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo generar la vista previa SQL.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleCopyPreview() {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.sqlPreview);
      setCopiedPreview(true);
      setTimeout(() => setCopiedPreview(false), 1800);
    } catch {
      setError('No se pudo copiar el código SQL al portapapeles.');
    }
  }

  const originUrl =
    typeof window !== 'undefined' ? window.location.origin : 'https://tu-servidor-basecore';

  const automationScript =
    automationOs === 'unix'
      ? `# Respaldo SQL periódico vía cron (ejemplo diario a las 02:00)\n0 2 * * * curl -fsS -X POST "${originUrl}/api/db/backup/sql" \\\n  -H "Authorization: Bearer <TOKEN_ADMINISTRADOR>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"dialect":"${dialect}","scope":"${scope}","includeSchema":true,"includeData":true}' \\\n  -o "/var/backups/basecore/respaldo-$(date +\\%F).sql"`
      : `# Tarea programada en Windows (PowerShell)\n$fecha = Get-Date -Format "yyyy-MM-dd"\nInvoke-RestMethod -Method Post -Uri "${originUrl}/api/db/backup/sql" \`\n  -Headers @{ Authorization = "Bearer <TOKEN_ADMINISTRADOR>" } \`\n  -ContentType "application/json" \`\n  -Body '{"dialect":"${dialect}","scope":"${scope}","includeSchema":true,"includeData":true}' \`\n  -OutFile "C:\\Backups\\BaseCore\\respaldo-$fecha.sql"`;

  async function handleCopyAutomation() {
    try {
      await navigator.clipboard.writeText(automationScript);
      setCopiedAutomation(true);
      setTimeout(() => setCopiedAutomation(false), 1800);
    } catch {
      setError('No se pudo copiar el comando de automatización.');
    }
  }

  if (loading && !status) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-20 bg-slate-100 rounded-lg animate-pulse" />
        <div className="h-48 bg-slate-100 rounded-lg animate-pulse" />
      </div>
    );
  }

  return (
    <div className="p-5 sm:p-6 space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* Resumen y frecuencia periódica */}
      {status && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200 bg-slate-50/50">
          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Estado de respaldo</div>
            <div className="mt-1.5 flex items-center gap-2 text-sm font-semibold">
              {status.interval === 'manual' ? (
                <span className="text-slate-800">Bajo demanda</span>
              ) : status.isOverdue ? (
                <>
                  <Clock className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                  <span className="text-amber-800">Respaldo pendiente</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-emerald-800">Al día</span>
                </>
              )}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Última exportación SQL</div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900 tabular-nums">
              {formatDateTime(status.lastBackupAt)}
            </div>
            {status.lastBackupBy && (
              <div className="mt-0.5 text-xs text-slate-500 truncate">
                Por {status.lastBackupBy}
              </div>
            )}
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Próximo vencimiento</div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900 tabular-nums">
              {status.interval === 'manual'
                ? 'Manual'
                : status.nextDueAt
                  ? formatDateTime(status.nextDueAt)
                  : 'Pendiente inicial'}
            </div>
            {status.lastBackupMeta && (
              <div className="mt-0.5 text-xs text-slate-500 truncate">{status.lastBackupMeta}</div>
            )}
          </div>

          <div className="p-4">
            <label
              htmlFor="backup-interval-select"
              className="block text-xs font-medium text-slate-500"
            >
              Frecuencia automática
            </label>
            {status.canExportFull ? (
              <select
                id="backup-interval-select"
                disabled={savingInterval}
                value={status.interval}
                onChange={(e) => handleIntervalChange(e.target.value as BackupInterval)}
                className="mt-1.5 w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 disabled:opacity-60"
              >
                <option value="manual">Manual (desactivada)</option>
                <option value="daily">Diaria (cada 24 horas)</option>
                <option value="weekly">Semanal (cada 7 días)</option>
                <option value="monthly">Mensual (cada 30 días)</option>
              </select>
            ) : (
              <div className="mt-1.5 text-sm font-semibold text-slate-900">
                {INTERVAL_LABELS[status.interval]}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Configurador de exportación SQL */}
      <div className="border border-slate-200 rounded-xl p-5 space-y-5 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <DatabaseBackup className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <span>Exportación completa en formato SQL</span>
            </h3>
            <p className="mt-1 text-xs text-slate-600 max-w-2xl">
              Genera un archivo <span className="font-mono">.sql</span> autoejecutable con esquema,
              claves primarias, restricciones e inserciones ordenadas para restaurar o migrar la
              base de datos.
            </p>
          </div>
          <button
            type="button"
            onClick={loadStatus}
            className="h-8 px-2.5 rounded-md border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Alcance */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-700">Alcance del respaldo</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!status?.canExportFull}
                onClick={() => handleChangeScope('full')}
                className={`p-3 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  scope === 'full'
                    ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="text-xs font-semibold">Base de datos completa</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {status?.canExportFull
                    ? 'Tablas de negocio + roles, usuarios, permisos y auditoría'
                    : 'Requiere sesión real de Administrador'}
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleChangeScope('business')}
                className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                  scope === 'business'
                    ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="text-xs font-semibold">Solo tablas de negocio</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  Tablas de datos creadas en el explorador ({status?.applicationTables.length ?? 0})
                </div>
              </button>
            </div>
            {scope === 'full' && (
              <p className="text-[11px] text-slate-500">
                Por seguridad, la tabla <span className="font-mono">sessions</span> exporta su
                estructura sin incluir tokens de sesión activos.
              </p>
            )}
          </div>

          {/* Dialecto */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-700">
              Dialecto SQL compatible
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['sqlite', 'SQLite'],
                  ['mysql', 'MySQL / MariaDB'],
                  ['pgsql', 'PostgreSQL'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setDialect(key);
                    setPreview(null);
                  }}
                  className={`h-9 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap truncate cursor-pointer ${
                    dialect === key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">
              {dialect === 'sqlite'
                ? 'Formato nativo idéntico al motor local de BaseCore (PRAGMA + DDL original).'
                : dialect === 'mysql'
                  ? 'Tipos InnoDB UTF-8MB4, AUTO_INCREMENT y comillas invertidas.'
                  : 'Tipos IDENTITY, BOOLEAN nativo, secuencias setval y comillas dobles.'}
            </p>
          </div>
        </div>

        {/* Opciones SQL */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-x-6 gap-y-2.5">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={includeSchema}
              onChange={(e) => setIncludeSchema(e.target.checked)}
              className="rounded border-slate-300 text-blue-700"
            />
            <span>Incluir estructura (CREATE TABLE)</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={includeData}
              onChange={(e) => setIncludeData(e.target.checked)}
              className="rounded border-slate-300 text-blue-700"
            />
            <span>Incluir datos (INSERT INTO)</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={includeDrop}
              onChange={(e) => setIncludeDrop(e.target.checked)}
              className="rounded border-slate-300 text-blue-700"
            />
            <span>Incluir DROP TABLE IF EXISTS previo</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={wrapTransaction}
              onChange={(e) => setWrapTransaction(e.target.checked)}
              className="rounded border-slate-300 text-blue-700"
            />
            <span>Envolver en transacción (BEGIN / COMMIT)</span>
          </label>
        </div>

        {/* Selección de tablas */}
        <div className="pt-2 border-t border-slate-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={useAllTables}
                onChange={(e) => setUseAllTables(e.target.checked)}
                className="rounded border-slate-300 text-blue-700"
              />
              <span className="tabular-nums">
                Incluir todas las tablas del alcance ({availableTablesForScope.length})
              </span>
            </label>

            {!useAllTables && (
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedTables(availableTablesForScope.map((t) => t.name))}
                  className="text-blue-700 hover:underline cursor-pointer"
                >
                  Marcar todas
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTables([])}
                  className="text-slate-600 hover:underline cursor-pointer"
                >
                  Desmarcar
                </button>
              </div>
            )}
          </div>

          {!useAllTables && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 p-3 rounded-lg bg-slate-50 border border-slate-200 max-h-44 overflow-y-auto">
              {availableTablesForScope.map((tbl) => (
                <label
                  key={tbl.name}
                  className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer min-w-0"
                >
                  <input
                    type="checkbox"
                    checked={selectedTables.includes(tbl.name)}
                    onChange={() => toggleTableSelection(tbl.name)}
                    className="rounded border-slate-300 text-blue-700 shrink-0"
                  />
                  <span className="font-mono truncate">{tbl.name}</span>
                  {tbl.rowCount !== null && (
                    <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                      ({tbl.rowCount})
                    </span>
                  )}
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Botones principales */}
        <div className="pt-2 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            disabled={loadingPreview}
            onClick={handleGeneratePreview}
            className="h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            <Eye className="w-4 h-4" />
            <span>{loadingPreview ? 'Generando vista...' : 'Vista previa SQL'}</span>
          </button>

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadBackup}
            className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            <span>{downloading ? 'Exportando SQL...' : 'Descargar respaldo (.sql)'}</span>
          </button>
        </div>
      </div>

      {/* Vista previa SQL */}
      {preview && (
        <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="font-mono text-xs font-semibold text-slate-900 truncate">
                {preview.filename}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <span>{preview.tablesExported.length} tablas</span>
                <span aria-hidden="true">·</span>
                <span>{preview.totalRows} registros</span>
                <span aria-hidden="true">·</span>
                <span>{formatByteSize(preview.byteSize)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">SHA-256 {preview.sha256.slice(0, 12)}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyPreview}
              className="h-8 px-3 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copiedPreview ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Copiado</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar SQL</span>
                </>
              )}
            </button>
          </div>
          <pre className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto max-h-96">
            <code>{preview.sqlPreview}</code>
          </pre>
        </div>
      )}

      {/* Automatización periódica externa */}
      <div className="border border-slate-200 rounded-xl p-5 space-y-3 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Terminal className="w-4 h-4 text-slate-500" aria-hidden="true" />
            <span>Automatización de respaldos periódicos (CLI / Cron)</span>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setAutomationOs('unix')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                automationOs === 'unix'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Linux / macOS
            </button>
            <button
              type="button"
              onClick={() => setAutomationOs('windows')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                automationOs === 'windows'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Windows
            </button>
          </div>
        </div>

        <p className="text-xs text-slate-600">
          Programa descargas periódicas automáticas desde tu servidor utilizando el endpoint
          autenticado con tu token de sesión ({user.roleName}).
        </p>

        <div className="relative">
          <pre className="p-3.5 pr-24 rounded-lg bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed overflow-x-auto">
            <code>{automationScript}</code>
          </pre>
          <button
            type="button"
            onClick={handleCopyAutomation}
            className="absolute top-2.5 right-2.5 h-7 px-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copiedAutomation ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copiar</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Historial de respaldos (solo administrador) */}
      {status?.canExportFull && (
        <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Historial de respaldos SQL realizados
            </h3>
            <span className="text-xs text-slate-500 tabular-nums">
              {status.history.length} evento(s)
            </span>
          </div>
          {status.history.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Todavía no se han generado descargas de respaldo SQL.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                    <th className="px-4 py-2.5">Fecha</th>
                    <th className="px-4 py-2.5">Usuario</th>
                    <th className="px-4 py-2.5">Archivo / Recurso</th>
                    <th className="px-4 py-2.5">Detalles</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {status.history.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {item.created_at}
                      </td>
                      <td className="px-4 py-2.5 text-slate-900 font-medium whitespace-nowrap">
                        {item.user_email}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                        {item.target}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{item.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
