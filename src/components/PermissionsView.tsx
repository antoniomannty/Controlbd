import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  DatabaseBackup,
  Download,
  Lock,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, downloadProtectedFile } from '../lib/api';
import {
  ALL_SIDEBAR_SECTION_IDS,
  getSidebarSectionLabel,
  SIDEBAR_SECTION_CATALOG,
} from '../lib/sidebarSections';
import {
  AuthUser,
  BackupInterval,
  PermissionItem,
  RoleItem,
  RolePermissionMapping,
  SidebarCustomTitles,
  SidebarSectionId,
  SqlBackupStatus,
} from '../types';

interface PermissionsViewProps {
  token: string;
  currentUser: AuthUser;
  sidebarTitles?: SidebarCustomTitles;
  onPermissionsChanged: () => void;
  onSidebarTitlesChanged?: (titles: SidebarCustomTitles) => void;
}

export function PermissionsView({
  token,
  currentUser,
  sidebarTitles = {},
  onPermissionsChanged,
  onSidebarTitlesChanged,
}: PermissionsViewProps) {
  const canManage = currentUser.permissions.includes('roles.manage');

  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [permissions, setPermissions] = useState<PermissionItem[]>([]);
  const [mappings, setMappings] = useState<RolePermissionMapping[]>([]);
  const [registrationMode, setRegistrationMode] = useState<'open' | 'approval' | 'closed'>('open');
  const [defaultRoleSlug, setDefaultRoleSlug] = useState('visor');
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Respaldos automáticos en segundo plano (configuración del administrador)
  const isAdminSession = currentUser.roleSlug === 'administrador';
  const [backupStatus, setBackupStatus] = useState<SqlBackupStatus | null>(null);
  const [savingBackupSchedule, setSavingBackupSchedule] = useState(false);
  const [runningAutoBackup, setRunningAutoBackup] = useState(false);
  const [downloadingAutoBackup, setDownloadingAutoBackup] = useState(false);

  // Modal nuevo rol
  const [showCreateRole, setShowCreateRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [newRolePerms, setNewRolePerms] = useState<number[]>([]);
  const [newRoleCustomizeSections, setNewRoleCustomizeSections] = useState(false);
  const [newRoleSections, setNewRoleSections] = useState<SidebarSectionId[]>(['overview']);
  const [creatingRole, setCreatingRole] = useState(false);
  const [savingSectionKey, setSavingSectionKey] = useState<string | null>(null);
  const [editingTitleId, setEditingTitleId] = useState<SidebarSectionId | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);

  async function loadMatrix() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        roles: RoleItem[];
        permissions: PermissionItem[];
        mappings: RolePermissionMapping[];
        settings: {
          registrationMode: 'open' | 'approval' | 'closed';
          defaultRegisterRoleSlug: string;
        };
      }>('/api/roles', { token });

      setRoles(data.roles);
      setPermissions(data.permissions);
      setMappings(data.mappings);
      setRegistrationMode(data.settings.registrationMode);
      setDefaultRoleSlug(data.settings.defaultRegisterRoleSlug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la matriz de permisos.');
    } finally {
      setLoading(false);
    }
  }

  async function loadBackupStatus() {
    if (!currentUser.permissions.includes('db.read')) return;
    try {
      const data = await apiRequest<SqlBackupStatus>('/api/db/backup/status', { token });
      setBackupStatus(data);
    } catch {
      // ignore if user cannot read backup status
    }
  }

  useEffect(() => {
    loadMatrix();
    loadBackupStatus();
  }, [token]);

  function hasPermission(roleId: number, permissionId: number): boolean {
    return mappings.some((m) => m.role_id === roleId && m.permission_id === permissionId);
  }

  async function togglePermission(role: RoleItem, perm: PermissionItem) {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);

    const currentlyEnabled = hasPermission(role.id, perm.id);
    const currentRolePermIds = mappings
      .filter((m) => m.role_id === role.id)
      .map((m) => m.permission_id);

    const nextIds = currentlyEnabled
      ? currentRolePermIds.filter((id) => id !== perm.id)
      : [...currentRolePermIds, perm.id];

    const key = `${role.id}-${perm.id}`;
    setSavingKey(key);

    try {
      await apiRequest(`/api/roles/${role.id}/permissions`, {
        method: 'PUT',
        token,
        body: { permissionIds: nextIds },
      });
      await loadMatrix();
      onPermissionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el permiso.');
    } finally {
      setSavingKey(null);
    }
  }

  async function handleSaveSettings(
    nextMode: 'open' | 'approval' | 'closed',
    nextSlug: string
  ) {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);
    try {
      const res = await apiRequest<{
        registrationMode: 'open' | 'approval' | 'closed';
        defaultRegisterRoleSlug: string;
      }>('/api/settings', {
        method: 'PATCH',
        token,
        body: { registrationMode: nextMode, defaultRegisterRoleSlug: nextSlug },
      });
      setRegistrationMode(res.registrationMode);
      setDefaultRoleSlug(res.defaultRegisterRoleSlug);
      setSavedNotice('Política de registro actualizada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar las políticas.');
    }
  }

  async function handleSaveBackupFrequency(nextInterval: BackupInterval) {
    if (!backupStatus?.canExportFull) return;
    setSavingBackupSchedule(true);
    setError(null);
    setSavedNotice(null);
    try {
      await apiRequest('/api/db/backup/schedule', {
        method: 'PATCH',
        token,
        body: { interval: nextInterval },
      });
      await loadBackupStatus();
      const label =
        nextInterval === 'daily'
          ? 'Diaria (cada 24 horas)'
          : nextInterval === 'weekly'
            ? 'Semanal (cada 7 días)'
            : nextInterval === 'monthly'
              ? 'Mensual (cada 30 días)'
              : 'Manual (desactivada)';
      setSavedNotice(`Frecuencia de respaldos automáticos actualizada a: ${label}.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar la frecuencia de respaldos automáticos.'
      );
    } finally {
      setSavingBackupSchedule(false);
    }
  }

  async function handleRunAutoBackupNow() {
    if (!backupStatus?.canExportFull) return;
    setRunningAutoBackup(true);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        filename: string;
        tablesCount: number;
        totalRows: number;
      }>('/api/db/backup/auto-run', {
        method: 'POST',
        token,
      });
      await loadBackupStatus();
      setSavedNotice(
        `Respaldo automático ejecutado (${res.filename} · ${res.tablesCount} tablas · ${res.totalRows} registros).`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo ejecutar el respaldo automático ahora.'
      );
    } finally {
      setRunningAutoBackup(false);
    }
  }

  async function handleDownloadLatestAutoBackup() {
    if (!backupStatus?.lastAutoBackupFile) return;
    setDownloadingAutoBackup(true);
    setError(null);
    try {
      await downloadProtectedFile(
        '/api/db/backup/auto-latest',
        backupStatus.lastAutoBackupFile,
        token
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo descargar el último respaldo automático.'
      );
    } finally {
      setDownloadingAutoBackup(false);
    }
  }

  function getRolePermissionCodesLocal(roleId: number): string[] {
    const permCodeById = new Map(permissions.map((p) => [p.id, p.code]));
    return mappings
      .filter((m) => m.role_id === roleId)
      .map((m) => permCodeById.get(m.permission_id))
      .filter((code): code is string => Boolean(code));
  }

  async function toggleRoleSidebarSection(role: RoleItem, sectionId: SidebarSectionId) {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);

    const currentEffective = role.effectiveSidebarSections ?? [];
    const currentlyActive = currentEffective.includes(sectionId);
    const nextSections = currentlyActive
      ? currentEffective.filter((id) => id !== sectionId)
      : ALL_SIDEBAR_SECTION_IDS.filter(
          (id) => id === sectionId || currentEffective.includes(id)
        );

    const key = `sec-${role.id}-${sectionId}`;
    setSavingSectionKey(key);
    try {
      await apiRequest(`/api/roles/${role.id}/sidebar-sections`, {
        method: 'PUT',
        token,
        body: { sidebarSections: nextSections },
      });
      await loadMatrix();
      onPermissionsChanged();
      setSavedNotice(`Apartados de barra lateral actualizados para el rol ${role.name}.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el acceso al apartado de la barra lateral.'
      );
    } finally {
      setSavingSectionKey(null);
    }
  }

  async function resetRoleSidebarSections(role: RoleItem) {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);
    const key = `sec-reset-${role.id}`;
    setSavingSectionKey(key);
    try {
      await apiRequest(`/api/roles/${role.id}/sidebar-sections`, {
        method: 'PUT',
        token,
        body: { sidebarSections: null },
      });
      await loadMatrix();
      onPermissionsChanged();
      setSavedNotice(
        `Los apartados del rol ${role.name} ahora se sincronizan automáticamente según sus permisos.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo restablecer la configuración de apartados del rol.'
      );
    } finally {
      setSavingSectionKey(null);
    }
  }

  async function saveCustomSectionTitle(sectionId: SidebarSectionId, nextValue: string) {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);
    setSavingTitle(true);
    try {
      const nextTitles: SidebarCustomTitles = { ...sidebarTitles };
      const cleaned = nextValue.trim();
      const defaultMeta = SIDEBAR_SECTION_CATALOG.find((s) => s.id === sectionId);
      if (!cleaned || (defaultMeta && cleaned === defaultMeta.label)) {
        delete nextTitles[sectionId];
      } else {
        nextTitles[sectionId] = cleaned;
      }

      const res = await apiRequest<{ ok: boolean; sidebarTitles: SidebarCustomTitles }>(
        '/api/sidebar-titles',
        {
          method: 'PUT',
          token,
          body: { titles: nextTitles },
        }
      );
      onSidebarTitlesChanged?.(res.sidebarTitles);
      setEditingTitleId(null);
      setEditingTitleValue('');
      setSavedNotice('Nombre de la sección actualizado en la barra lateral.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el título de la sección.'
      );
    } finally {
      setSavingTitle(false);
    }
  }

  async function resetAllCustomSectionTitles() {
    if (!canManage) return;
    setError(null);
    setSavedNotice(null);
    setSavingTitle(true);
    try {
      const res = await apiRequest<{ ok: boolean; sidebarTitles: SidebarCustomTitles }>(
        '/api/sidebar-titles',
        {
          method: 'PUT',
          token,
          body: { titles: {} },
        }
      );
      onSidebarTitlesChanged?.(res.sidebarTitles);
      setEditingTitleId(null);
      setSavedNotice('Todos los nombres de la barra lateral se restablecieron a su valor original.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron restablecer los títulos.'
      );
    } finally {
      setSavingTitle(false);
    }
  }

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setCreatingRole(true);
    setError(null);
    try {
      await apiRequest('/api/roles', {
        method: 'POST',
        token,
        body: {
          name: newRoleName,
          description: newRoleDesc,
          permissionIds: newRolePerms,
          sidebarSections: newRoleCustomizeSections ? newRoleSections : null,
        },
      });
      setShowCreateRole(false);
      setNewRoleName('');
      setNewRoleDesc('');
      setNewRolePerms([]);
      setNewRoleCustomizeSections(false);
      setNewRoleSections(['overview']);
      await loadMatrix();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el rol.');
    } finally {
      setCreatingRole(false);
    }
  }

  async function handleDeleteRole(role: RoleItem) {
    setError(null);
    try {
      await apiRequest(`/api/roles/${role.id}`, { method: 'DELETE', token });
      await loadMatrix();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el rol.');
    }
  }

  if (!canManage && !currentUser.permissions.includes('users.view')) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido a Permisos</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({currentUser.roleName}) no tiene permiso para administrar roles.
        </p>
      </div>
    );
  }

  const categories = Array.from(new Set(permissions.map((p) => p.category)));

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {savedNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <span>{savedNotice}</span>
          <button type="button" onClick={() => setSavedNotice(null)} className="p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Política de registro público */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-xl">
            <h2 className="text-base font-semibold text-slate-900">
              Política de registro de nuevos usuarios
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Controla cómo pueden registrarse cuentas nuevas desde la pantalla de acceso y qué rol
              reciben automáticamente.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-2">
              Modalidad de registro público
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['open', 'Abierto'],
                  ['approval', 'Con aprobación'],
                  ['closed', 'Cerrado'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!canManage}
                  onClick={() => handleSaveSettings(mode, defaultRoleSlug)}
                  className={`h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed ${
                    registrationMode === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="default-register-role"
              className="block text-xs font-medium text-slate-600 mb-2"
            >
              Rol inicial para autorregistro
            </label>
            <select
              id="default-register-role"
              disabled={!canManage}
              value={defaultRoleSlug}
              onChange={(e) => handleSaveSettings(registrationMode, e.target.value)}
              className="w-full h-11 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 disabled:bg-slate-100"
            >
              {roles
                .filter((r) => r.slug !== 'administrador')
                .map((r) => (
                  <option key={r.id} value={r.slug}>
                    {r.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
      </div>

      {/* Respaldos automáticos en segundo plano (configuración del administrador) */}
      {(isAdminSession || canManage) && backupStatus && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="flex items-center gap-2">
                <DatabaseBackup className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-900">
                  Respaldos automáticos en segundo plano
                </h2>
              </div>
              <p className="mt-1 text-sm text-slate-600">
                Define la frecuencia con la que el servidor genera y almacena copias SQL completas
                automáticamente en segundo plano sin interrumpir la operación.
              </p>
            </div>

            {backupStatus.canExportFull && (
              <div className="flex flex-wrap items-center gap-2">
                {backupStatus.lastAutoBackupFile && (
                  <button
                    type="button"
                    disabled={downloadingAutoBackup}
                    onClick={handleDownloadLatestAutoBackup}
                    className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {downloadingAutoBackup ? 'Descargando...' : 'Descargar último (.sql)'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={runningAutoBackup}
                  onClick={handleRunAutoBackupNow}
                  className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{runningAutoBackup ? 'Respaldando...' : 'Ejecutar respaldo ahora'}</span>
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7">
              <span className="block text-xs font-medium text-slate-600 mb-2">
                Frecuencia de ejecución automática
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    ['daily', 'Diaria', 'Cada 24 horas'],
                    ['weekly', 'Semanal', 'Cada 7 días'],
                    ['monthly', 'Mensual', 'Cada 30 días'],
                    ['manual', 'Desactivada', 'Solo manual'],
                  ] as const
                ).map(([value, title, subtitle]) => {
                  const selected = backupStatus.interval === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      disabled={!backupStatus.canExportFull || savingBackupSchedule}
                      onClick={() => handleSaveBackupFrequency(value)}
                      className={`p-3 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                        selected
                          ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                          : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{title}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{subtitle}</div>
                    </button>
                  );
                })}
              </div>
              {!backupStatus.canExportFull && (
                <p className="mt-2 text-xs text-amber-800">
                  Inicia sesión con tu cuenta real de Administrador para modificar la frecuencia de
                  respaldos automáticos.
                </p>
              )}
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50/60 divide-y divide-slate-200 text-xs">
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-slate-500 font-medium">Última copia guardada</span>
                <span className="font-semibold text-slate-900 tabular-nums text-right">
                  {backupStatus.lastBackupAt
                    ? new Date(backupStatus.lastBackupAt).toLocaleString('es-ES', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })
                    : 'Pendiente inicial'}
                </span>
              </div>
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-slate-500 font-medium">Próxima ejecución</span>
                <span className="font-semibold text-slate-900 tabular-nums text-right inline-flex items-center gap-1.5">
                  {backupStatus.interval === 'manual' ? (
                    'Desactivada'
                  ) : backupStatus.isOverdue ? (
                    <>
                      <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                      <span className="text-amber-800">Programada en breve</span>
                    </>
                  ) : backupStatus.nextDueAt ? (
                    new Date(backupStatus.nextDueAt).toLocaleString('es-ES', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                  ) : (
                    'Programada'
                  )}
                </span>
              </div>
              {backupStatus.lastBackupMeta && (
                <div className="px-4 py-2.5 text-[11px] text-slate-600 truncate">
                  {backupStatus.lastBackupMeta}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Matriz de permisos RBAC */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Matriz de permisos por rol</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {canManage
                ? 'Haz clic en cualquier casilla para conceder o revocar un permiso en tiempo real.'
                : 'Vista de solo lectura de permisos asignados.'}
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowCreateRole(true)}
              className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo rol</span>
            </button>
          )}
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70">
                  <th className="px-6 py-3 text-xs font-medium text-slate-600 min-w-[260px]">
                    Permiso y capacidad
                  </th>
                  {roles.map((role) => (
                    <th
                      key={role.id}
                      className="px-4 py-3 text-center text-xs font-semibold text-slate-900 min-w-[130px]"
                    >
                      <div className="flex items-center justify-center gap-1.5">
                        <span>{role.name}</span>
                        {canManage && role.is_system === 0 && (role.user_count ?? 0) === 0 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRole(role)}
                            title="Eliminar rol personalizado"
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] font-normal text-slate-500 tabular-nums">
                        {role.user_count ?? 0} usuario(s)
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {categories.map((category) => (
                  <React.Fragment key={category}>
                    <tr className="bg-slate-50/50">
                      <td
                        colSpan={roles.length + 1}
                        className="px-6 py-2 text-xs font-semibold text-slate-700"
                      >
                        {category}
                      </td>
                    </tr>
                    {permissions
                      .filter((p) => p.category === category)
                      .map((perm) => (
                        <tr key={perm.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-6 py-3">
                            <div className="font-medium text-slate-900">{perm.name}</div>
                            <div className="text-xs text-slate-500">
                              <span className="font-mono text-slate-600">{perm.code}</span>
                              <span className="mx-1.5" aria-hidden="true">
                                ·
                              </span>
                              <span>{perm.description}</span>
                            </div>
                          </td>
                          {roles.map((role) => {
                            const active = hasPermission(role.id, perm.id);
                            const isLockedAdminPerm =
                              role.slug === 'administrador' && perm.code === 'roles.manage';
                            const isSaving = savingKey === `${role.id}-${perm.id}`;

                            return (
                              <td key={role.id} className="px-4 py-3 text-center">
                                <button
                                  type="button"
                                  disabled={!canManage || isLockedAdminPerm || isSaving}
                                  onClick={() => togglePermission(role, perm)}
                                  aria-label={`${perm.name} para ${role.name}: ${
                                    active ? 'Permitido' : 'Denegado'
                                  }`}
                                  className={`w-8 h-8 rounded-lg inline-flex items-center justify-center border transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                                    active
                                      ? 'bg-blue-700 border-blue-700 text-white hover:bg-blue-800'
                                      : 'bg-white border-slate-300 text-transparent hover:border-slate-400'
                                  }`}
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Selector de apartados de la barra lateral por rol según sus permisos */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2">
              <PanelLeft className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Apartados de la barra lateral por rol
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Selecciona qué apartados de la barra lateral puede ver y abrir cada rol y personaliza
              sus nombres visibles. También puedes ajustar los apartados de un usuario específico
              desde la sección <strong className="text-slate-700">Usuarios</strong>.
            </p>
          </div>
          {canManage && Object.keys(sidebarTitles).length > 0 && (
            <button
              type="button"
              disabled={savingTitle}
              onClick={resetAllCustomSectionTitles}
              className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Restablecer nombres</span>
            </button>
          )}
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70">
                  <th className="px-6 py-3 text-xs font-medium text-slate-600 min-w-[260px]">
                    Apartado de la barra lateral
                  </th>
                  {roles.map((role) => {
                    const effectiveCount = role.effectiveSidebarSections?.length ?? 0;
                    const isCustom = role.sidebarSections !== null && role.sidebarSections !== undefined;
                    return (
                      <th
                        key={`sec-head-${role.id}`}
                        className="px-4 py-3 text-center text-xs font-semibold text-slate-900 min-w-[130px]"
                      >
                        <div>{role.name}</div>
                        <div className="mt-0.5 text-[11px] font-normal text-slate-500 tabular-nums">
                          {effectiveCount}/{SIDEBAR_SECTION_CATALOG.length} activo(s)
                        </div>
                        {canManage && isCustom && (
                          <button
                            type="button"
                            disabled={savingSectionKey === `sec-reset-${role.id}`}
                            onClick={() => resetRoleSidebarSections(role)}
                            title="Restablecer todos los apartados permitidos por su rol"
                            className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline cursor-pointer disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            <span>Auto</span>
                          </button>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {SIDEBAR_SECTION_CATALOG.map((section) => {
                  const displayedLabel = getSidebarSectionLabel(section.id, sidebarTitles);
                  const isRenamed = Boolean(
                    sidebarTitles[section.id] &&
                      sidebarTitles[section.id]!.trim() !== section.label
                  );
                  const isEditingThisTitle = editingTitleId === section.id;

                  return (
                  <tr key={section.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-6 py-3">
                      {isEditingThisTitle ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveCustomSectionTitle(section.id, editingTitleValue);
                          }}
                          className="flex flex-wrap items-center gap-1.5 mb-1"
                        >
                          <input
                            type="text"
                            maxLength={48}
                            autoFocus
                            value={editingTitleValue}
                            onChange={(e) => setEditingTitleValue(e.target.value)}
                            placeholder={section.label}
                            className="h-8 px-2.5 rounded-lg border border-blue-400 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                          />
                          <button
                            type="submit"
                            disabled={savingTitle}
                            className="h-8 px-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            Guardar
                          </button>
                          <button
                            type="button"
                            disabled={savingTitle}
                            onClick={() => {
                              setEditingTitleId(null);
                              setEditingTitleValue('');
                            }}
                            className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium whitespace-nowrap cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-slate-900">{displayedLabel}</span>
                          {isRenamed && (
                            <span className="text-[11px] text-slate-400">
                              (Original: {section.label})
                            </span>
                          )}
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTitleId(section.id);
                                setEditingTitleValue(displayedLabel);
                              }}
                              title={`Editar nombre de «${displayedLabel}»`}
                              aria-label={`Editar nombre de ${displayedLabel}`}
                              className="p-1 rounded text-slate-400 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                          {canManage && isRenamed && (
                            <button
                              type="button"
                              disabled={savingTitle}
                              onClick={() => saveCustomSectionTitle(section.id, '')}
                              title="Restablecer nombre original"
                              className="text-[11px] text-slate-500 hover:text-slate-900 hover:underline cursor-pointer"
                            >
                              Restablecer
                            </button>
                          )}
                        </div>
                      )}
                      <div className="text-xs text-slate-500">
                        <span className="font-mono text-slate-600">
                          {section.permissionHint}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span>{section.description}</span>
                      </div>
                    </td>
                    {roles.map((role) => {
                      const rolePermCodes = getRolePermissionCodesLocal(role.id);
                      const permitted = section.isPermitted(role.slug, rolePermCodes);
                      const active = (role.effectiveSidebarSections ?? []).includes(section.id);
                      const isLockedAdmin =
                        role.slug === 'administrador' &&
                        (section.id === 'overview' || section.id === 'permissions');
                      const isSaving = savingSectionKey === `sec-${role.id}-${section.id}`;

                      return (
                        <td key={`${role.id}-${section.id}`} className="px-4 py-3 text-center">
                          {!permitted ? (
                            <span
                              title={`Requiere permiso: ${section.permissionHint}`}
                              className="w-8 h-8 rounded-lg inline-flex items-center justify-center border border-slate-200 bg-slate-50 text-slate-300 cursor-not-allowed"
                            >
                              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!canManage || isLockedAdmin || isSaving}
                              onClick={() => toggleRoleSidebarSection(role, section.id)}
                              aria-label={`Apartado ${section.label} para ${role.name}: ${
                                active ? 'Visible' : 'Oculto'
                              }`}
                              title={
                                isLockedAdmin
                                  ? 'Requerido para el rol Administrador'
                                  : active
                                    ? 'Visible en la barra lateral (clic para ocultar)'
                                    : 'Oculto en la barra lateral (clic para permitir)'
                              }
                              className={`w-8 h-8 rounded-lg inline-flex items-center justify-center border transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                                active
                                  ? 'bg-blue-700 border-blue-700 text-white hover:bg-blue-800'
                                  : 'bg-white border-slate-300 text-transparent hover:border-slate-400'
                              }`}
                            >
                              <Check className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal nuevo rol */}
      {showCreateRole && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Crear nuevo rol</h3>
              <button
                type="button"
                onClick={() => setShowCreateRole(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateRole} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Nombre del rol
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={50}
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  placeholder="Ej. Analista Comercial"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Descripción
                </label>
                <input
                  type="text"
                  value={newRoleDesc}
                  onChange={(e) => setNewRoleDesc(e.target.value)}
                  placeholder="Alcance y responsabilidades del rol"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>
              <div>
                <span className="block text-sm font-medium text-slate-800 mb-2">
                  Permisos iniciales
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {permissions.map((p) => {
                    const checked = newRolePerms.includes(p.id);
                    return (
                      <label
                        key={p.id}
                        className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setNewRolePerms((prev) =>
                              e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                            );
                          }}
                          className="mt-0.5 rounded border-slate-300 text-blue-700"
                        />
                        <div>
                          <div className="font-medium text-slate-900">{p.name}</div>
                          <div className="font-mono text-[11px] text-slate-500">{p.code}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="pt-1 border-t border-slate-100 space-y-2.5">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={newRoleCustomizeSections}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setNewRoleCustomizeSections(next);
                      if (next) {
                        const selectedCodes = permissions
                          .filter((p) => newRolePerms.includes(p.id))
                          .map((p) => p.code);
                        setNewRoleSections(
                          SIDEBAR_SECTION_CATALOG.filter((s) =>
                            s.isPermitted('custom', selectedCodes)
                          ).map((s) => s.id)
                        );
                      }
                    }}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <span>Seleccionar apartados visibles en la barra lateral</span>
                </label>

                {newRoleCustomizeSections && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {SIDEBAR_SECTION_CATALOG.map((sec) => {
                      const selectedCodes = permissions
                        .filter((p) => newRolePerms.includes(p.id))
                        .map((p) => p.code);
                      const permitted = sec.isPermitted('custom', selectedCodes);
                      const checked = permitted && newRoleSections.includes(sec.id);
                      return (
                        <label
                          key={sec.id}
                          className={`flex items-start gap-2 p-2 rounded-lg border text-xs ${
                            permitted
                              ? 'border-slate-200 hover:bg-slate-50 cursor-pointer'
                              : 'border-slate-100 bg-slate-50 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={!permitted}
                            checked={checked}
                            onChange={(e) => {
                              setNewRoleSections((prev) =>
                                e.target.checked
                                  ? [...prev, sec.id]
                                  : prev.filter((id) => id !== sec.id)
                              );
                            }}
                            className="mt-0.5 rounded border-slate-300 text-blue-700"
                          />
                          <div>
                            <div className="font-medium text-slate-900">
                              {getSidebarSectionLabel(sec.id, sidebarTitles)}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {permitted ? sec.permissionHint : `Requiere ${sec.permissionHint}`}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreateRole(false)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingRole}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {creatingRole ? 'Creando...' : 'Crear rol'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
