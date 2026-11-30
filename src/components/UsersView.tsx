import React, { useEffect, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Eye,
  KeyRound,
  Link2,
  Lock,
  Mail,
  PanelLeft,
  PlugZap,
  Search,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { buildPasswordResetMailtoUrl, buildRegistrationMailtoUrl } from '../lib/shareEmail';
import {
  ALL_SIDEBAR_SECTION_IDS,
  getSidebarSectionLabel,
  SIDEBAR_SECTION_CATALOG,
} from '../lib/sidebarSections';
import {
  AuthUser,
  PasswordResetRequestItem,
  PhpMyAdminConfig,
  RoleItem,
  ShareLinkItem,
  SidebarCustomTitles,
  SidebarSectionId,
  UserDirectoryItem,
} from '../types';
import { ShareLinkModal } from './ShareLinkModal';
import { XampPhpMyAdminModal } from './XampPhpMyAdminModal';

interface UsersViewProps {
  token: string;
  currentUser: AuthUser;
  sidebarTitles?: SidebarCustomTitles;
  registrationMode?: 'open' | 'approval' | 'closed';
  sharedInviteUrls?: Record<number, string>;
  shareLinksVersion?: number;
  onInviteCreatedGlobal?: (link: ShareLinkItem, fullUrl: string) => void;
  onImpersonateUser?: (userId: number) => Promise<void>;
  onOpenRegistrations?: () => void;
  onSidebarAccessChanged?: () => void;
}

export function UsersView({
  token,
  currentUser,
  sidebarTitles = {},
  registrationMode = 'open',
  sharedInviteUrls = {},
  shareLinksVersion = 0,
  onInviteCreatedGlobal,
  onImpersonateUser,
  onOpenRegistrations,
  onSidebarAccessChanged,
}: UsersViewProps) {
  const canView = currentUser.permissions.includes('users.view');
  const canCreate = currentUser.permissions.includes('users.create');
  const canEdit = currentUser.permissions.includes('users.edit');
  const canDelete = currentUser.permissions.includes('users.delete');
  const canManageRoles = currentUser.permissions.includes('roles.manage');
  const canReadDb = currentUser.permissions.includes('db.read');
  const isAdmin = currentUser.roleSlug === 'administrador';

  const [users, setUsers] = useState<UserDirectoryItem[]>([]);
  const [roles, setRoles] = useState<(RoleItem & { permissions?: string[] })[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'pending' | 'suspended'>('all');

  // Modal registrar usuario
  const [showCreate, setShowCreate] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [withoutEmail, setWithoutEmail] = useState(false);
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState<number>(0);
  const [status, setStatus] = useState<'active' | 'pending'>('active');
  const [creating, setCreating] = useState(false);

  // Confirmar eliminación
  const [deleteTarget, setDeleteTarget] = useState<UserDirectoryItem | null>(null);
  const [switchingUserId, setSwitchingUserId] = useState<number | null>(null);

  // Enlaces compartidos e invitaciones
  const [usersTab, setUsersTab] = useState<'directory' | 'links'>('directory');
  const [showShareModal, setShowShareModal] = useState(false);
  const [shareLinks, setShareLinks] = useState<ShareLinkItem[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [sessionInviteUrls, setSessionInviteUrls] = useState<Record<number, string>>({});
  const [copiedLinkId, setCopiedLinkId] = useState<number | null>(null);

  // Conexión phpMyAdmin (Auto 3s)
  const [showConnectionModal, setShowConnectionModal] = useState(false);
  const [phpMyAdminConfig, setPhpMyAdminConfig] = useState<PhpMyAdminConfig | null>(null);

  // Solicitudes y restablecimiento de contraseña
  const [resetRequests, setResetRequests] = useState<PasswordResetRequestItem[]>([]);
  const [dismissingRequestId, setDismissingRequestId] = useState<number | null>(null);
  const [passwordModalUser, setPasswordModalUser] = useState<UserDirectoryItem | null>(null);
  const [passwordModalTab, setPasswordModalTab] = useState<'link' | 'direct'>('link');
  const [resetLinkHours, setResetLinkHours] = useState<number>(24);
  const [generatingResetLink, setGeneratingResetLink] = useState(false);
  const [generatedResetResult, setGeneratedResetResult] = useState<{
    rawToken: string;
    fullUrl: string;
    expiresAt: string;
  } | null>(null);
  const [copiedResetType, setCopiedResetType] = useState<'url' | 'code' | null>(null);
  const [directPassword, setDirectPassword] = useState('');
  const [directPasswordConfirm, setDirectPasswordConfirm] = useState('');
  const [savingDirectPassword, setSavingDirectPassword] = useState(false);
  const [passwordModalError, setPasswordModalError] = useState<string | null>(null);
  const [passwordModalSuccess, setPasswordModalSuccess] = useState<string | null>(null);

  // Apartados de la barra lateral por usuario
  const [createCustomizeSections, setCreateCustomizeSections] = useState(false);
  const [createSelectedSections, setCreateSelectedSections] = useState<SidebarSectionId[]>([
    'overview',
  ]);
  const [sidebarModalUser, setSidebarModalUser] = useState<UserDirectoryItem | null>(null);
  const [sidebarModalMode, setSidebarModalMode] = useState<'inherit' | 'custom'>('inherit');
  const [sidebarModalSections, setSidebarModalSections] = useState<SidebarSectionId[]>([]);
  const [savingSidebarAccess, setSavingSidebarAccess] = useState(false);
  const [sidebarModalError, setSidebarModalError] = useState<string | null>(null);

  async function loadUsers() {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ users: UserDirectoryItem[]; roles: RoleItem[] }>(
        '/api/users',
        { token }
      );
      setUsers(data.users);
      setRoles(data.roles);
      if (!roleId && data.roles.length > 0) {
        const defaultRole = data.roles.find((r) => r.slug === 'visor') ?? data.roles[0];
        setRoleId(defaultRole.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la lista de usuarios.');
    } finally {
      setLoading(false);
    }
  }

  async function loadShareLinks() {
    if (!canView && !canCreate) return;
    setLoadingLinks(true);
    try {
      const data = await apiRequest<{ links: ShareLinkItem[] }>('/api/share-links', { token });
      setShareLinks(data.links);
    } catch {
      // ignore if user has no access
    } finally {
      setLoadingLinks(false);
    }
  }

  async function loadResetRequests() {
    if (!canEdit) return;
    try {
      const data = await apiRequest<{ requests: PasswordResetRequestItem[] }>(
        '/api/users/password-reset-requests',
        { token }
      );
      setResetRequests(data.requests);
    } catch {
      // ignore if user cannot manage reset requests
    }
  }

  async function loadPhpMyAdminStatus() {
    if (!canReadDb) return;
    try {
      const res = await apiRequest<{ config: PhpMyAdminConfig }>('/api/xampp/connection', {
        token,
      });
      setPhpMyAdminConfig(res.config);
    } catch {
      // ignore if user cannot read phpMyAdmin config
    }
  }

  useEffect(() => {
    loadUsers();
    loadResetRequests();
    loadPhpMyAdminStatus();
  }, [token]);

  useEffect(() => {
    loadShareLinks();
  }, [token, shareLinksVersion]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<{
        id: number;
        username?: string | null;
        email?: string | null;
      }>('/api/users', {
        method: 'POST',
        token,
        body: {
          fullName,
          email: isAdmin && withoutEmail ? '' : email,
          username: username.trim(),
          withoutEmail: isAdmin && withoutEmail,
          password,
          roleId,
          status,
          sidebarSections:
            canManageRoles && createCustomizeSections ? createSelectedSections : null,
        },
      });
      setShowCreate(false);
      setFullName('');
      setUsername('');
      setEmail('');
      setWithoutEmail(false);
      setPassword('');
      setCreateCustomizeSections(false);
      setCreateSelectedSections(['overview']);
      if (!created.email && created.username) {
        setNotice(
          `Usuario "${fullName.trim()}" creado sin correo electrónico. Podrá iniciar sesión con el usuario: ${created.username}`
        );
      } else {
        setNotice(`Usuario "${fullName.trim()}" registrado correctamente.`);
      }
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar el usuario.');
    } finally {
      setCreating(false);
    }
  }

  function openSidebarModal(targetUser: UserDirectoryItem) {
    const isCustom =
      targetUser.sidebar_sections !== null && targetUser.sidebar_sections !== undefined;
    const initialSections =
      targetUser.effective_sidebar_sections ??
      targetUser.role_sidebar_sections ??
      ['overview'];
    setSidebarModalUser(targetUser);
    setSidebarModalMode(isCustom ? 'custom' : 'inherit');
    setSidebarModalSections(initialSections);
    setSidebarModalError(null);
  }

  async function handleSaveUserSidebarSections(e: React.FormEvent) {
    e.preventDefault();
    if (!sidebarModalUser) return;
    setSavingSidebarAccess(true);
    setSidebarModalError(null);
    setNotice(null);
    try {
      const payloadSections =
        sidebarModalMode === 'inherit'
          ? null
          : ALL_SIDEBAR_SECTION_IDS.filter((id) => sidebarModalSections.includes(id));

      await apiRequest(`/api/users/${sidebarModalUser.id}/sidebar-sections`, {
        method: 'PUT',
        token,
        body: { sidebarSections: payloadSections },
      });

      const targetName = sidebarModalUser.full_name;
      setSidebarModalUser(null);
      await loadUsers();
      onSidebarAccessChanged?.();
      setNotice(
        sidebarModalMode === 'inherit'
          ? `Los apartados de ${targetName} ahora se heredan de su rol.`
          : `Apartados de la barra lateral actualizados para ${targetName}.`
      );
    } catch (err) {
      setSidebarModalError(
        err instanceof Error
          ? err.message
          : 'No se pudieron guardar los apartados de la barra lateral.'
      );
    } finally {
      setSavingSidebarAccess(false);
    }
  }

  async function handleUpdateUser(
    targetUser: UserDirectoryItem,
    patch: { roleId?: number; status?: 'active' | 'pending' | 'suspended' }
  ) {
    setError(null);
    try {
      await apiRequest(`/api/users/${targetUser.id}`, {
        method: 'PATCH',
        token,
        body: patch,
      });
      await loadUsers();
      if (targetUser.id === currentUser.id) {
        onSidebarAccessChanged?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el usuario.');
    }
  }

  async function handleDeleteUser() {
    if (!deleteTarget) return;
    setError(null);
    try {
      await apiRequest(`/api/users/${deleteTarget.id}`, {
        method: 'DELETE',
        token,
      });
      setDeleteTarget(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el usuario.');
      setDeleteTarget(null);
    }
  }

  async function handleRevokeLink(linkId: number) {
    setError(null);
    try {
      await apiRequest(`/api/share-links/${linkId}/revoke`, {
        method: 'PATCH',
        token,
      });
      await loadShareLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo revocar el enlace.');
    }
  }

  async function handleDeleteLink(linkId: number) {
    setError(null);
    try {
      await apiRequest(`/api/share-links/${linkId}`, {
        method: 'DELETE',
        token,
      });
      setShareLinks((prev) => prev.filter((l) => l.id !== linkId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el enlace.');
    }
  }

  async function handleCopySessionUrl(linkId: number, url: string) {
    setError(null);
    const copied = await copyToClipboard(url);
    if (copied) {
      setCopiedLinkId(linkId);
      setTimeout(() => setCopiedLinkId(null), 1800);
    } else {
      setError('No se pudo copiar el enlace al portapapeles.');
    }
  }

  function openPasswordResetModal(targetUser: UserDirectoryItem, initialTab: 'link' | 'direct' = 'link') {
    setPasswordModalUser(targetUser);
    setPasswordModalTab(targetUser.status === 'active' ? initialTab : 'direct');
    setResetLinkHours(24);
    setGeneratedResetResult(null);
    setCopiedResetType(null);
    setDirectPassword('');
    setDirectPasswordConfirm('');
    setPasswordModalError(null);
    setPasswordModalSuccess(null);
  }

  function openResetModalFromRequest(reqItem: PasswordResetRequestItem, tab: 'link' | 'direct') {
    const matched = users.find((u) => u.id === reqItem.user_id);
    const target: UserDirectoryItem = matched ?? {
      id: reqItem.user_id,
      full_name: reqItem.full_name,
      username: reqItem.username,
      email: reqItem.email,
      role_id: 0,
      role_name: reqItem.role_name,
      role_slug: reqItem.role_slug,
      status: 'active',
      last_login_at: null,
      created_at: reqItem.created_at,
    };
    openPasswordResetModal(target, tab);
  }

  async function handleGenerateResetLink() {
    if (!passwordModalUser) return;
    setGeneratingResetLink(true);
    setPasswordModalError(null);
    setPasswordModalSuccess(null);
    try {
      const data = await apiRequest<{ rawToken: string; expiresAt: string }>(
        `/api/users/${passwordModalUser.id}/reset-password-link`,
        {
          method: 'POST',
          token,
          body: { expiresInHours: resetLinkHours },
        }
      );
      const fullUrl = `${window.location.origin}/?reset=${encodeURIComponent(data.rawToken)}`;
      setGeneratedResetResult({
        rawToken: data.rawToken,
        fullUrl,
        expiresAt: data.expiresAt,
      });
      await loadResetRequests();
    } catch (err) {
      setPasswordModalError(
        err instanceof Error ? err.message : 'No se pudo generar el enlace de recuperación.'
      );
    } finally {
      setGeneratingResetLink(false);
    }
  }

  async function handleCopyResetText(type: 'url' | 'code', value: string) {
    setPasswordModalError(null);
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedResetType(type);
      setTimeout(() => setCopiedResetType(null), 1800);
    } else {
      setPasswordModalError('No se pudo copiar al portapapeles.');
    }
  }

  async function handleSaveDirectPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!passwordModalUser) return;
    setPasswordModalError(null);
    setPasswordModalSuccess(null);

    if (directPassword !== directPasswordConfirm) {
      setPasswordModalError('Las contraseñas ingresadas no coinciden.');
      return;
    }

    setSavingDirectPassword(true);
    try {
      await apiRequest(`/api/users/${passwordModalUser.id}/password`, {
        method: 'POST',
        token,
        body: { newPassword: directPassword },
      });
      setDirectPassword('');
      setDirectPasswordConfirm('');
      setPasswordModalSuccess(
        `Contraseña actualizada para ${passwordModalUser.full_name}. Se cerraron sus sesiones anteriores.`
      );
      await Promise.all([loadUsers(), loadResetRequests()]);
    } catch (err) {
      setPasswordModalError(
        err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.'
      );
    } finally {
      setSavingDirectPassword(false);
    }
  }

  async function handleDismissResetRequest(requestId: number) {
    setError(null);
    setDismissingRequestId(requestId);
    try {
      await apiRequest(`/api/users/password-reset-requests/${requestId}`, {
        method: 'DELETE',
        token,
      });
      setResetRequests((prev) => prev.filter((item) => item.id !== requestId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descartar la solicitud.');
    } finally {
      setDismissingRequestId(null);
    }
  }

  if (!canView) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido a Usuarios</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({currentUser.roleName}) no incluye el permiso{' '}
          <span className="font-mono">users.view</span>.
        </p>
      </div>
    );
  }

  const filtered = users.filter((u) => {
    if (statusFilter !== 'all' && u.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      u.full_name.toLowerCase().includes(q) ||
      (u.email ?? '').toLowerCase().includes(q) ||
      (u.username ?? '').toLowerCase().includes(q) ||
      u.role_name.toLowerCase().includes(q)
    );
  });

  const activeCount = users.filter((u) => u.status === 'active').length;
  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const suspendedCount = users.filter((u) => u.status === 'suspended').length;

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1 text-red-700 hover:text-red-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 text-emerald-700 hover:text-emerald-950"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isAdmin && pendingCount > 0 && onOpenRegistrations && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-sm text-amber-950">
          <span>
            Hay <strong className="tabular-nums">{pendingCount}</strong> solicitud(es) de nuevo
            registro pendiente(s) de aprobación.
          </span>
          <button
            type="button"
            onClick={onOpenRegistrations}
            className="h-9 px-3.5 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            Gestionar solicitudes
          </button>
        </div>
      )}

      {canEdit && resetRequests.length > 0 && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-blue-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-blue-950">
              <KeyRound className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
              <span>
                Solicitudes pendientes de restablecimiento de contraseña ({resetRequests.length})
              </span>
            </div>
            <span className="text-xs text-blue-800">
              Genera un enlace temporal o asigna una nueva contraseña para el usuario.
            </span>
          </div>
          <div className="divide-y divide-blue-200/70 bg-white/80">
            {resetRequests.map((reqItem) => (
              <div
                key={reqItem.id}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-slate-900">
                    {reqItem.full_name}{' '}
                    <span className="font-normal text-slate-500">
                      ({reqItem.email ?? (reqItem.username ? `@${reqItem.username}` : 'Sin correo')} ·{' '}
                      {reqItem.role_name})
                    </span>
                  </div>
                  <div className="text-slate-600">
                    Identificador enviado:{' '}
                    <span className="font-mono text-slate-800">{reqItem.identifier_submitted}</span>
                    {reqItem.note ? ` · Nota: ${reqItem.note}` : ''}
                    <span className="text-slate-400">
                      {' '}
                      · {reqItem.created_at.replace('T', ' ').slice(0, 16)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openResetModalFromRequest(reqItem, 'link')}
                    className="h-8 px-3 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Generar enlace</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openResetModalFromRequest(reqItem, 'direct')}
                    className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                    <span>Asignar clave</span>
                  </button>
                  <button
                    type="button"
                    disabled={dismissingRequestId === reqItem.id}
                    onClick={() => handleDismissResetRequest(reqItem.id)}
                    className="h-8 px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 font-medium cursor-pointer disabled:opacity-50"
                  >
                    {dismissingRequestId === reqItem.id ? 'Descartando...' : 'Descartar'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Resumen numérico sin tarjetas anidadas */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Total de cuentas</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-950 tabular-nums">{users.length}</div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Cuentas activas</div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-700 tabular-nums">{activeCount}</div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Pendientes de aprobación</div>
          <div className="mt-1.5 text-2xl font-bold text-amber-700 tabular-nums">{pendingCount}</div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Suspendidas</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-700 tabular-nums">{suspendedCount}</div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setUsersTab('directory')}
                className={`h-7 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  usersTab === 'directory'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Directorio
              </button>
              <button
                type="button"
                onClick={() => setUsersTab('links')}
                className={`h-7 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  usersTab === 'links'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Enlaces compartidos ({shareLinks.filter((l) => l.status === 'active').length})
              </button>
            </div>

            {usersTab === 'directory' && (
              <>
                <div className="relative w-full sm:w-60">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar por nombre, correo o rol..."
                    className="h-9 pl-9 pr-3 w-full rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
                  {(
                    [
                      ['all', 'Todos'],
                      ['active', 'Activos'],
                      ['pending', 'Pendientes'],
                      ['suspended', 'Suspendidos'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setStatusFilter(key)}
                      className={`h-7 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        statusFilter === key
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canReadDb && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setShowConnectionModal(true);
                }}
                title="Configurar conexión y exportación automática cada 3s a MySQL/phpMyAdmin"
                className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <PlugZap
                  className={`w-3.5 h-3.5 ${
                    phpMyAdminConfig?.backgroundSyncEnabled || phpMyAdminConfig?.autoExportEnabled
                      ? 'text-emerald-600'
                      : 'text-slate-500'
                  }`}
                />
                <span>
                  {phpMyAdminConfig?.connectionMode === 'apache'
                    ? phpMyAdminConfig.backgroundSyncEnabled
                      ? 'Apache · Auto 3s'
                      : phpMyAdminConfig.autoExportEnabled
                        ? 'Apache · Auto'
                        : 'Conexión Apache'
                    : phpMyAdminConfig?.backgroundSyncEnabled
                      ? 'phpMyAdmin · Auto 3s'
                      : phpMyAdminConfig?.autoExportEnabled
                        ? 'phpMyAdmin · Auto'
                        : 'Conexión phpMyAdmin'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setError(null);
                setShowShareModal(true);
              }}
              className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Link2 className="w-4 h-4 text-blue-700" />
              <span>Generar link</span>
            </button>

            {canCreate && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setWithoutEmail(false);
                  setCreateCustomizeSections(false);
                  setCreateSelectedSections(['overview']);
                  setShowCreate(true);
                }}
                className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>Registrar usuario</span>
              </button>
            )}
          </div>
        </div>

        {usersTab === 'links' ? (
          loadingLinks ? (
            <div className="p-5 space-y-3">
              <div className="h-10 bg-slate-100 rounded animate-pulse" />
              <div className="h-10 bg-slate-100 rounded animate-pulse" />
            </div>
          ) : shareLinks.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">
                Aún no hay enlaces compartidos generados
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Genera un enlace de invitación con rol y caducidad para compartirlo con nuevos
                usuarios.
              </p>
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="mt-4 h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Link2 className="w-4 h-4" />
                <span>Generar primer enlace</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                    <th className="px-5 py-3">Enlace / Etiqueta</th>
                    <th className="px-5 py-3">Rol asignado</th>
                    <th className="px-5 py-3">Usos</th>
                    <th className="px-5 py-3">Caducidad</th>
                    <th className="px-5 py-3">Estado</th>
                    <th className="px-5 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {shareLinks.map((link) => {
                    const sessionUrl = sessionInviteUrls[link.id] ?? sharedInviteUrls[link.id];
                    const statusLabel =
                      link.status === 'active'
                        ? 'Activo'
                        : link.status === 'revoked'
                          ? 'Revocado'
                          : link.status === 'expired'
                            ? 'Caducado'
                            : 'Agotado';
                    const statusColor =
                      link.status === 'active'
                        ? 'text-emerald-700'
                        : link.status === 'revoked'
                          ? 'text-red-700'
                          : 'text-slate-500';

                    return (
                      <tr key={link.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">
                            {link.label || 'Enlace de invitación'}
                          </div>
                          <div className="text-xs text-slate-500 font-mono">
                            {link.token_preview}
                            {link.creator_name ? ` · por ${link.creator_name}` : ''}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-700">
                          <div>{link.role_name ?? 'Acceso directo'}</div>
                          <div className="text-[11px] text-slate-500">
                            {link.auto_activate ? 'Activación automática' : 'Con aprobación'}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-700">
                          {link.uses_count} / {link.max_uses ?? '∞'}
                        </td>
                        <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-500">
                          {link.expires_at
                            ? new Date(link.expires_at).toLocaleDateString('es-ES')
                            : 'Sin caducidad'}
                        </td>
                        <td className="px-5 py-3">
                          <span className={`text-xs font-medium ${statusColor}`}>{statusLabel}</span>
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {sessionUrl && link.status === 'active' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleCopySessionUrl(link.id, sessionUrl)}
                                  className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                                >
                                  {copiedLinkId === link.id ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                                      <span>Copiado</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3.5 h-3.5" />
                                      <span>Copiar</span>
                                    </>
                                  )}
                                </button>
                                <a
                                  href={buildRegistrationMailtoUrl({
                                    url: sessionUrl,
                                    senderName: currentUser.fullName,
                                    label: link.label,
                                    roleName: link.role_name,
                                    autoActivate: link.auto_activate,
                                    isInvite: true,
                                  })}
                                  title="Enviar enlace de registro por correo"
                                  className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <Mail className="w-3.5 h-3.5 text-blue-700" />
                                  <span>Correo</span>
                                </a>
                              </>
                            )}
                            {canCreate && link.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => handleRevokeLink(link.id)}
                                title="Revocar enlace"
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-amber-50 hover:border-amber-300 text-xs font-medium text-slate-700 hover:text-amber-900 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Ban className="w-3.5 h-3.5" />
                                <span>Revocar</span>
                              </button>
                            )}
                            {canCreate && (
                              <button
                                type="button"
                                onClick={() => handleDeleteLink(link.id)}
                                title="Eliminar enlace"
                                aria-label="Eliminar enlace"
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : loading ? (
          <div className="p-5 space-y-3">
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No se encontraron usuarios con los criterios aplicados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                  <th className="px-5 py-3">Usuario</th>
                  <th className="px-5 py-3">Rol asignado</th>
                  <th className="px-5 py-3">Estado</th>
                  <th className="px-5 py-3">Último acceso</th>
                  {(canEdit || canDelete || isAdmin) && (
                    <th className="px-5 py-3 text-right">Acciones</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const statusText =
                    u.status === 'active'
                      ? 'Activo'
                      : u.status === 'pending'
                        ? 'Pendiente'
                        : 'Suspendido';
                  const statusClass =
                    u.status === 'active'
                      ? 'text-emerald-700'
                      : u.status === 'pending'
                        ? 'text-amber-700'
                        : 'text-red-700';

                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">
                          {u.full_name}
                          {isSelf && (
                            <span className="ml-2 text-xs text-slate-500 font-normal">(Tú)</span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">
                          {u.email ? (
                            u.username ? (
                              <span>
                                {u.email} · <span className="font-mono">@{u.username}</span>
                              </span>
                            ) : (
                              u.email
                            )
                          ) : u.username ? (
                            <span>
                              <span className="font-mono text-slate-700">@{u.username}</span> · Sin
                              correo electrónico
                            </span>
                          ) : (
                            'Sin correo electrónico'
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        {canEdit && (canManageRoles || u.role_slug !== 'administrador') ? (
                          <select
                            aria-label={`Rol de ${u.full_name}`}
                            value={u.role_id}
                            onChange={(e) =>
                              handleUpdateUser(u, { roleId: Number(e.target.value) })
                            }
                            className="h-8 px-2.5 rounded-md border border-slate-300 bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                          >
                            {roles
                              .filter((r) => canManageRoles || r.slug !== 'administrador')
                              .map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                          </select>
                        ) : (
                          <span className="text-slate-700">{u.role_name}</span>
                        )}
                        <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                          Apartados:{' '}
                          {u.sidebar_sections !== null && u.sidebar_sections !== undefined
                            ? `Personalizado (${u.effective_sidebar_sections?.length ?? 0})`
                            : `Según rol (${u.effective_sidebar_sections?.length ?? 0})`}
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        <span className={`text-xs font-medium ${statusClass}`}>{statusText}</span>
                      </td>
                      <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-500">
                        {u.last_login_at ? u.last_login_at.replace('T', ' ').slice(0, 16) : 'Sin registro'}
                      </td>
                      {(canEdit || canDelete || isAdmin) && (
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {canManageRoles && (
                              <button
                                type="button"
                                onClick={() => openSidebarModal(u)}
                                title={`Seleccionar apartados de barra lateral para ${u.full_name}`}
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              >
                                <PanelLeft className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                                <span>Apartados</span>
                              </button>
                            )}
                            {isAdmin && !isSelf && u.status === 'active' && onImpersonateUser && (
                              <button
                                type="button"
                                disabled={switchingUserId === u.id}
                                onClick={async () => {
                                  setError(null);
                                  setSwitchingUserId(u.id);
                                  try {
                                    await onImpersonateUser(u.id);
                                  } catch (err) {
                                    setError(
                                      err instanceof Error
                                        ? err.message
                                        : 'No se pudo activar la vista de usuario.'
                                    );
                                  } finally {
                                    setSwitchingUserId(null);
                                  }
                                }}
                                title={`Ver la aplicación como ${u.full_name}`}
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>{switchingUserId === u.id ? 'Cambiando...' : 'Ver como'}</span>
                              </button>
                            )}
                            {canEdit && (canManageRoles || u.role_slug !== 'administrador') && (
                              <button
                                type="button"
                                onClick={() =>
                                  openPasswordResetModal(u, u.status === 'active' ? 'link' : 'direct')
                                }
                                title={`Restablecer contraseña de ${u.full_name}`}
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              >
                                <KeyRound className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                                <span>Clave</span>
                              </button>
                            )}
                            {isAdmin && u.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => handleUpdateUser(u, { status: 'active' })}
                                className="h-8 px-2.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>Aprobar</span>
                              </button>
                            )}
                            {canEdit && u.status === 'active' && !isSelf && (
                              <button
                                type="button"
                                onClick={() => handleUpdateUser(u, { status: 'suspended' })}
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                              >
                                Suspender
                              </button>
                            )}
                            {canEdit && u.status === 'suspended' && (
                              <button
                                type="button"
                                onClick={() => handleUpdateUser(u, { status: 'active' })}
                                className="h-8 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                              >
                                Reactivar
                              </button>
                            )}
                            {canDelete && !isSelf && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(u)}
                                aria-label={`Eliminar a ${u.full_name}`}
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal registrar usuario */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Registrar nuevo usuario</h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateUser} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Nombre completo
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>
              {isAdmin && (
                <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={withoutEmail}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setWithoutEmail(next);
                      if (next) setEmail('');
                    }}
                    className="mt-0.5 rounded border-slate-300 text-blue-700"
                  />
                  <span className="text-xs leading-relaxed">
                    <span className="block font-semibold text-slate-900">
                      Crear usuario sin correo obligatorio
                    </span>
                    <span className="block text-slate-500">
                      Solo el administrador puede dar de alta cuentas sin correo. El acceso se realizará con nombre de usuario y contraseña.
                    </span>
                  </span>
                </label>
              )}

              {(!isAdmin || !withoutEmail) && (
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1">
                    Correo electrónico
                  </label>
                  <input
                    type="email"
                    required={!isAdmin || !withoutEmail}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="usuario@empresa.com"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  {isAdmin && withoutEmail
                    ? 'Nombre de usuario (para iniciar sesión)'
                    : 'Nombre de usuario (opcional)'}
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={
                    isAdmin && withoutEmail
                      ? 'Ej. operador1 (si queda vacío se genera automático)'
                      : 'Ej. jperez'
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm text-slate-900 placeholder:font-sans"
                />
                {isAdmin && withoutEmail && (
                  <p className="mt-1 text-xs text-slate-500">
                    Solo letras, números, punto, guion o guion bajo. Se usará junto a la contraseña para entrar.
                  </p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Contraseña inicial
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 8 caracteres, letras y números"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1">Rol</label>
                  <select
                    value={roleId}
                    onChange={(e) => {
                      const nextRoleId = Number(e.target.value);
                      setRoleId(nextRoleId);
                      const nextRole = roles.find((r) => r.id === nextRoleId);
                      if (nextRole) {
                        setCreateSelectedSections(
                          nextRole.effectiveSidebarSections ?? ['overview']
                        );
                      }
                    }}
                    className="w-full h-10 px-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                  >
                    {roles
                      .filter((r) => canManageRoles || r.slug !== 'administrador')
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1">Estado</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as 'active' | 'pending')}
                    className="w-full h-10 px-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                  >
                    <option value="active">Activo</option>
                    <option value="pending">Pendiente</option>
                  </select>
                </div>
              </div>

              {canManageRoles && (
                <div className="pt-1 border-t border-slate-100 space-y-2.5">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={createCustomizeSections}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setCreateCustomizeSections(checked);
                        if (checked) {
                          const selectedRole = roles.find((r) => r.id === roleId);
                          setCreateSelectedSections(
                            selectedRole?.effectiveSidebarSections ?? ['overview']
                          );
                        }
                      }}
                      className="rounded border-slate-300 text-blue-700"
                    />
                    <span>Seleccionar apartados de la barra lateral para este usuario</span>
                  </label>

                  {createCustomizeSections && (() => {
                    const selectedRole = roles.find((r) => r.id === roleId);
                    const roleSlug = selectedRole?.slug ?? 'visor';
                    const rolePerms = selectedRole?.permissions ?? [];
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
                        {SIDEBAR_SECTION_CATALOG.map((sec) => {
                          const permitted = sec.isPermitted(roleSlug, rolePerms);
                          const lockedAdmin =
                            roleSlug === 'administrador' &&
                            (sec.id === 'overview' || sec.id === 'permissions');
                          const checked =
                            permitted &&
                            (lockedAdmin || createSelectedSections.includes(sec.id));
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
                                disabled={!permitted || lockedAdmin}
                                checked={checked}
                                onChange={(e) => {
                                  setCreateSelectedSections((prev) =>
                                    e.target.checked
                                      ? [...prev, sec.id]
                                      : prev.filter((id) => id !== sec.id)
                                  );
                                }}
                                className="mt-0.5 rounded border-slate-300 text-blue-700"
                              />
                              <div className="min-w-0">
                                <div className="font-medium text-slate-900 truncate">
                                  {getSidebarSectionLabel(sec.id, sidebarTitles)}
                                </div>
                                <div className="font-mono text-[10px] text-slate-500 truncate">
                                  {permitted ? sec.permissionHint : `Sin ${sec.permissionHint}`}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {creating ? 'Registrando...' : 'Crear usuario'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal confirmar borrado */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg p-6">
            <h3 className="text-base font-semibold text-slate-900">Eliminar cuenta de usuario</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Deseas eliminar la cuenta de <span className="font-medium">{deleteTarget.full_name}</span>{' '}
              ({deleteTarget.email ?? (deleteTarget.username ? `@${deleteTarget.username}` : 'sin correo')})? Esta acción revocará todas sus sesiones activas.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDeleteUser}
                className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer"
              >
                Eliminar cuenta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal restablecer contraseña */}
      {passwordModalUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => setPasswordModalUser(null)}
        >
          <div
            className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Restablecer contraseña</h3>
                <p className="text-xs text-slate-500">
                  {passwordModalUser.full_name} ·{' '}
                  {passwordModalUser.email ??
                    (passwordModalUser.username ? `@${passwordModalUser.username}` : 'Sin correo')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPasswordModalUser(null)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  disabled={passwordModalUser.status !== 'active'}
                  onClick={() => {
                    setPasswordModalTab('link');
                    setPasswordModalError(null);
                    setPasswordModalSuccess(null);
                  }}
                  className={`h-8 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    passwordModalTab === 'link'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Enlace de un solo uso
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPasswordModalTab('direct');
                    setPasswordModalError(null);
                    setPasswordModalSuccess(null);
                  }}
                  className={`h-8 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    passwordModalTab === 'direct'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Asignar clave directa
                </button>
              </div>

              {passwordModalUser.status !== 'active' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  Esta cuenta aún no está activa. Solo puedes asignar una clave directa o activar la cuenta antes de generar un enlace de recuperación.
                </div>
              )}

              {passwordModalError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {passwordModalError}
                </div>
              )}

              {passwordModalSuccess && (
                <div
                  role="status"
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
                >
                  {passwordModalSuccess}
                </div>
              )}

              {passwordModalTab === 'link' ? (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Genera un enlace o código temporal de un solo uso para que el usuario defina su propia contraseña nueva desde la pantalla de acceso.
                  </p>

                  <div>
                    <label
                      htmlFor="reset-link-expiry"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Vigencia del enlace
                    </label>
                    <select
                      id="reset-link-expiry"
                      value={resetLinkHours}
                      onChange={(e) => setResetLinkHours(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                    >
                      <option value={1}>1 hora</option>
                      <option value={24}>24 horas (recomendado)</option>
                      <option value={72}>72 horas (3 días)</option>
                      <option value={168}>7 días</option>
                    </select>
                  </div>

                  {generatedResetResult ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
                      <div className="text-xs font-semibold text-emerald-950">
                        Enlace de recuperación generado (un solo uso)
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-emerald-900">Enlace directo:</div>
                        <div className="p-2.5 rounded-lg bg-white border border-emerald-200 font-mono text-[11px] text-slate-800 break-all">
                          {generatedResetResult.fullUrl}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-emerald-900">
                          Código alternativo:
                        </div>
                        <div className="p-2 rounded-lg bg-white border border-emerald-200 font-mono text-[11px] text-slate-800 break-all">
                          {generatedResetResult.rawToken}
                        </div>
                      </div>
                      <div className="text-[11px] text-emerald-900">
                        Expira:{' '}
                        <span className="font-mono">
                          {new Date(generatedResetResult.expiresAt).toLocaleString('es-ES')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyResetText('url', generatedResetResult.fullUrl)
                          }
                          className="h-9 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {copiedResetType === 'url' ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {copiedResetType === 'url' ? 'Enlace copiado' : 'Copiar enlace'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyResetText('code', generatedResetResult.rawToken)
                          }
                          className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>
                            {copiedResetType === 'code' ? 'Código copiado' : 'Copiar código'}
                          </span>
                        </button>
                        <a
                          href={buildPasswordResetMailtoUrl({
                            to: passwordModalUser.email ?? undefined,
                            recipientName: passwordModalUser.full_name,
                            url: generatedResetResult.fullUrl,
                            rawToken: generatedResetResult.rawToken,
                            senderName: currentUser.fullName,
                            expiresAt: generatedResetResult.expiresAt,
                          })}
                          className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5"
                        >
                          <Mail className="w-3.5 h-3.5 text-blue-700" />
                          <span>Enviar por correo</span>
                        </a>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-end gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setPasswordModalUser(null)}
                        className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Cerrar
                      </button>
                      <button
                        type="button"
                        disabled={generatingResetLink || passwordModalUser.status !== 'active'}
                        onClick={handleGenerateResetLink}
                        className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                      >
                        {generatingResetLink ? 'Generando...' : 'Generar enlace de recuperación'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <form onSubmit={handleSaveDirectPassword} className="space-y-4">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Asigna una nueva contraseña directamente. Todas las sesiones abiertas de este usuario se cerrarán al guardar.
                  </p>
                  <div>
                    <label
                      htmlFor="direct-reset-password"
                      className="block text-sm font-medium text-slate-800 mb-1"
                    >
                      Nueva contraseña
                    </label>
                    <input
                      id="direct-reset-password"
                      type="password"
                      required
                      minLength={8}
                      value={directPassword}
                      onChange={(e) => setDirectPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres, letras y números"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="direct-reset-password-confirm"
                      className="block text-sm font-medium text-slate-800 mb-1"
                    >
                      Confirmar nueva contraseña
                    </label>
                    <input
                      id="direct-reset-password-confirm"
                      type="password"
                      required
                      minLength={8}
                      value={directPasswordConfirm}
                      onChange={(e) => setDirectPasswordConfirm(e.target.value)}
                      placeholder="Repite la nueva contraseña"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setPasswordModalUser(null)}
                      className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Cerrar
                    </button>
                    <button
                      type="submit"
                      disabled={savingDirectPassword}
                      className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                    >
                      {savingDirectPassword ? 'Guardando...' : 'Actualizar contraseña'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      <ShareLinkModal
        open={showShareModal}
        onClose={() => setShowShareModal(false)}
        token={token}
        currentUser={currentUser}
        roles={roles}
        registrationMode={registrationMode}
        onInviteCreated={(createdLink, fullUrl) => {
          setSessionInviteUrls((prev) => ({ ...prev, [createdLink.id]: fullUrl }));
          setShareLinks((prev) => [createdLink, ...prev]);
          onInviteCreatedGlobal?.(createdLink, fullUrl);
        }}
      />

      {canReadDb && (
        <XampPhpMyAdminModal
          isOpen={showConnectionModal}
          onClose={() => setShowConnectionModal(false)}
          token={token}
          isAdmin={isAdmin}
          onConfigUpdated={(cfg) => setPhpMyAdminConfig(cfg)}
        />
      )}

      {/* Modal apartados de la barra lateral por usuario */}
      {sidebarModalUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => {
            if (!savingSidebarAccess) setSidebarModalUser(null);
          }}
        >
          <div
            className="w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <PanelLeft className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-slate-900 truncate">
                    Apartados de la barra lateral · {sidebarModalUser.full_name}
                  </h3>
                  <p className="text-xs text-slate-500 truncate">
                    Rol: <strong className="text-slate-700">{sidebarModalUser.role_name}</strong> ·{' '}
                    {sidebarModalUser.role_permissions?.length ?? 0} permiso(s) del rol
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={savingSidebarAccess}
                onClick={() => setSidebarModalUser(null)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveUserSidebarSections} className="p-6 space-y-4">
              {sidebarModalError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {sidebarModalError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSidebarModalMode('inherit');
                    setSidebarModalSections(
                      sidebarModalUser.role_sidebar_sections ?? ['overview']
                    );
                  }}
                  className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                    sidebarModalMode === 'inherit'
                      ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold">
                    Según su rol ({sidebarModalUser.role_name})
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Hereda automáticamente los apartados habilitados del rol.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarModalMode('custom')}
                  className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                    sidebarModalMode === 'custom'
                      ? 'border-blue-600 bg-blue-50/70 text-slate-950'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold">Selección personalizada</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Elige manualmente qué apartados permitidos verá este usuario.
                  </div>
                </button>
              </div>

              {sidebarModalMode === 'custom' && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-600">
                    Solo puedes activar apartados autorizados por los permisos de su rol.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const perms = sidebarModalUser.role_permissions ?? [];
                        setSidebarModalSections(
                          SIDEBAR_SECTION_CATALOG.filter((s) =>
                            s.isPermitted(sidebarModalUser.role_slug, perms)
                          ).map((s) => s.id)
                        );
                      }}
                      className="text-blue-700 hover:underline font-medium cursor-pointer"
                    >
                      Marcar permitidos
                    </button>
                    <span className="text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (sidebarModalUser.role_slug === 'administrador') {
                          setSidebarModalSections(['overview', 'permissions']);
                        } else {
                          setSidebarModalSections(['overview']);
                        }
                      }}
                      className="text-slate-600 hover:underline font-medium cursor-pointer"
                    >
                      Solo esenciales
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {SIDEBAR_SECTION_CATALOG.map((section) => {
                  const rolePerms = sidebarModalUser.role_permissions ?? [];
                  const permitted = section.isPermitted(sidebarModalUser.role_slug, rolePerms);
                  const lockedAdmin =
                    sidebarModalUser.role_slug === 'administrador' &&
                    (section.id === 'overview' || section.id === 'permissions');
                  const activeList =
                    sidebarModalMode === 'inherit'
                      ? sidebarModalUser.role_sidebar_sections ?? []
                      : sidebarModalSections;
                  const checked = permitted && (lockedAdmin || activeList.includes(section.id));

                  return (
                    <label
                      key={section.id}
                      className={`px-4 py-2.5 flex items-center justify-between gap-3 ${
                        !permitted
                          ? 'bg-slate-50/70 opacity-70 cursor-not-allowed'
                          : sidebarModalMode === 'inherit' || lockedAdmin
                            ? 'bg-white cursor-default'
                            : 'bg-white hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-900">
                            {getSidebarSectionLabel(section.id, sidebarTitles)}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {section.permissionHint}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          {permitted
                            ? section.description
                            : `Requiere permiso (${section.permissionHint}) en el rol ${sidebarModalUser.role_name}`}
                        </p>
                      </div>

                      {!permitted ? (
                        <span
                          title={`Falta permiso: ${section.permissionHint}`}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 shrink-0"
                        >
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Sin permiso</span>
                        </span>
                      ) : (
                        <input
                          type="checkbox"
                          disabled={sidebarModalMode === 'inherit' || lockedAdmin}
                          checked={checked}
                          onChange={(e) => {
                            const isChecked = e.target.checked;
                            setSidebarModalSections((prev) =>
                              isChecked
                                ? ALL_SIDEBAR_SECTION_IDS.filter(
                                    (id) => id === section.id || prev.includes(id)
                                  )
                                : prev.filter((id) => id !== section.id)
                            );
                          }}
                          className="h-4 w-4 rounded border-slate-300 text-blue-700 shrink-0 disabled:opacity-60"
                        />
                      )}
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={savingSidebarAccess}
                  onClick={() => setSidebarModalUser(null)}
                  className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingSidebarAccess}
                  className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {savingSidebarAccess ? 'Guardando...' : 'Guardar apartados'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
