import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Calculator,
  Check,
  CheckCircle2,
  Code2,
  Database,
  Eye,
  FileSpreadsheet,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Pencil,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { AuditView } from './components/AuditView';
import { ClaimsView } from './components/ClaimsView';
import { DashboardView } from './components/DashboardView';
import { DatabaseView } from './components/DatabaseView';
import { OfflineBanner } from './components/OfflineBanner';
import { PermissionsView } from './components/PermissionsView';
import { PhpProjectView } from './components/PhpProjectView';
import { PublicClaimFormView } from './components/PublicClaimFormView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RegistrationRequestsView } from './components/RegistrationRequestsView';
import { ReportsView } from './components/ReportsView';
import { ShareLinkModal } from './components/ShareLinkModal';
import { SiloCalculatorView } from './components/SiloCalculatorView';
import { UsersView } from './components/UsersView';
import { ApiError, apiRequest } from './lib/api';
import {
  getEligibleSidebarSections,
  getSidebarSectionLabel,
  SIDEBAR_SECTION_CATALOG,
} from './lib/sidebarSections';
import {
  AppUpdateState,
  AuthStatus,
  AuthUser,
  ImpersonatorInfo,
  OverviewData,
  ShareLinkItem,
  SidebarCustomTitles,
  SidebarSectionId,
} from './types';

type NavSection = SidebarSectionId;

export default function App() {
  const [claimFormRoute, setClaimFormRoute] = useState<{
    token: string;
    channel: 'web' | 'email' | 'whatsapp';
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const rawToken = params.get('claimForm')?.trim() ?? '';
    if (!rawToken) return null;
    const rawCh = params.get('ch')?.trim().toLowerCase() ?? '';
    const channel: 'web' | 'email' | 'whatsapp' =
      rawCh === 'email' ? 'email' : rawCh === 'whatsapp' ? 'whatsapp' : 'web';
    return { token: rawToken, channel };
  });
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [impersonatedBy, setImpersonatedBy] = useState<ImpersonatorInfo | null>(null);
  const [stoppingImpersonation, setStoppingImpersonation] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openCreateTableOnDb, setOpenCreateTableOnDb] = useState(false);
  const [openBackupOnDb, setOpenBackupOnDb] = useState(false);
  const [pendingRegistrations, setPendingRegistrations] = useState(0);
  const [showSidebarShareModal, setShowSidebarShareModal] = useState(false);
  const [sharedInviteUrls, setSharedInviteUrls] = useState<Record<number, string>>({});
  const [shareLinksVersion, setShareLinksVersion] = useState(0);
  const [deletingRecentLogId, setDeletingRecentLogId] = useState<number | null>(null);
  const [confirmClearRecentLogs, setConfirmClearRecentLogs] = useState(false);
  const [clearingRecentLogs, setClearingRecentLogs] = useState(false);
  const [recentActivityError, setRecentActivityError] = useState<string | null>(null);
  const [showAppUpdateModal, setShowAppUpdateModal] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [appUpdateError, setAppUpdateError] = useState<string | null>(null);
  const [releaseNotesInput, setReleaseNotesInput] = useState('');
  const [serverAppState, setServerAppState] = useState<AppUpdateState | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateState | null>(null);
  const [dismissedRevision, setDismissedRevision] = useState<number | null>(null);
  const [applyingClientUpdate, setApplyingClientUpdate] = useState(false);
  const [clientUpdateNotice, setClientUpdateNotice] = useState<string | null>(null);
  const [keepSessionOnUpdate, setKeepSessionOnUpdate] = useState(true);
  const [dataSyncKey, setDataSyncKey] = useState(0);
  const baselineRevisionRef = useRef<number | null>(null);
  const [appUpdateResult, setAppUpdateResult] = useState<{
    revision: number;
    updatedAt: string;
    updatedBy: string;
    releaseNotes: string;
    appVersion: string;
    integrityStatus: string;
    tablesPreserved: number;
    totalRowsPreserved: number;
    tableNames: string[];
    notifiedClientsCount: number;
    swUpdated: boolean;
  } | null>(null);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmNewPasswordInput, setConfirmNewPasswordInput] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState<string | null>(null);
  const [changePasswordSuccess, setChangePasswordSuccess] = useState<string | null>(null);
  const [sidebarTitles, setSidebarTitles] = useState<SidebarCustomTitles>({});
  const [editingSidebarTitles, setEditingSidebarTitles] = useState(false);
  const [sidebarTitleDrafts, setSidebarTitleDrafts] = useState<SidebarCustomTitles>({});
  const [savingSidebarTitles, setSavingSidebarTitles] = useState(false);
  const [sidebarTitlesError, setSidebarTitlesError] = useState<string | null>(null);

  function openChangePasswordModal() {
    setCurrentPasswordInput('');
    setNewPasswordInput('');
    setConfirmNewPasswordInput('');
    setChangePasswordError(null);
    setChangePasswordSuccess(null);
    setShowChangePasswordModal(true);
  }

  async function handleChangeOwnPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setChangePasswordError(null);
    setChangePasswordSuccess(null);

    if (newPasswordInput !== confirmNewPasswordInput) {
      setChangePasswordError('Las contraseñas nuevas no coinciden.');
      return;
    }

    setChangingPassword(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        token,
        body: {
          currentPassword: currentPasswordInput,
          newPassword: newPasswordInput,
        },
      });
      setCurrentPasswordInput('');
      setNewPasswordInput('');
      setConfirmNewPasswordInput('');
      setChangePasswordSuccess(
        'Contraseña actualizada correctamente. Tus otras sesiones abiertas han sido cerradas.'
      );
    } catch (err) {
      setChangePasswordError(
        err instanceof Error ? err.message : 'No se pudo cambiar la contraseña.'
      );
    } finally {
      setChangingPassword(false);
    }
  }

  function handleInviteCreatedGlobal(link: ShareLinkItem, fullUrl: string) {
    setSharedInviteUrls((prev) => ({ ...prev, [link.id]: fullUrl }));
    setShareLinksVersion((v) => v + 1);
  }

  const fetchAuthStatus = useCallback(async () => {
    try {
      const data = await apiRequest<AuthStatus>('/api/auth/status');
      setAuthStatus(data);
    } catch {
      setAuthStatus({ needsBootstrap: false, hasEnvPasscode: false, registrationMode: 'open' });
    }
  }, []);

  const refreshMe = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiRequest<{
        user: AuthUser;
        sidebarTitles?: SidebarCustomTitles;
        pendingRegistrationsCount?: number;
        impersonatedBy?: ImpersonatorInfo | null;
      }>('/api/auth/me', { token });
      setUser(data.user);
      if (data.sidebarTitles) {
        setSidebarTitles(data.sidebarTitles);
      }
      setPendingRegistrations(data.pendingRegistrationsCount ?? 0);
      setImpersonatedBy(data.impersonatedBy ?? null);
    } catch {
      setToken(null);
      setUser(null);
      setImpersonatedBy(null);
      setPendingRegistrations(0);
    }
  }, [token]);

  const loadOverview = useCallback(async () => {
    if (!token) return;
    setLoadingOverview(true);
    try {
      const data = await apiRequest<OverviewData>('/api/overview', { token });
      setOverview(data);
      setPendingRegistrations(data.users.pending ?? 0);
    } catch {
      // handled gracefully
    } finally {
      setLoadingOverview(false);
    }
  }, [token]);

  useEffect(() => {
    fetchAuthStatus();
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (token) {
      refreshMe();
    }
  }, [token, refreshMe]);

  useEffect(() => {
    if (!clientUpdateNotice) return;
    const timer = setTimeout(() => {
      setClientUpdateNotice(null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [clientUpdateNotice]);

  useEffect(() => {
    if (token && activeSection === 'overview') {
      loadOverview();
    }
  }, [token, activeSection, user?.id, dataSyncKey, loadOverview]);

  useEffect(() => {
    if (!user) return;
    const allowed =
      user.allowedSections ?? getEligibleSidebarSections(user.roleSlug, user.permissions);
    if (allowed.length > 0 && !allowed.includes(activeSection)) {
      setActiveSection(allowed[0]);
    }
  }, [user, activeSection]);

  const syncAppVersion = useCallback(async () => {
    if (!token) return;
    try {
      const state = await apiRequest<AppUpdateState>('/api/app/version', { token });
      setServerAppState(state);
      if (baselineRevisionRef.current === null) {
        baselineRevisionRef.current = state.revision;
      } else if (state.revision > baselineRevisionRef.current) {
        setAvailableUpdate(state);
      }
    } catch {
      // Ignore transient version check errors
    }
  }, [token]);

  useEffect(() => {
    if (!token) {
      baselineRevisionRef.current = null;
      setServerAppState(null);
      setAvailableUpdate(null);
      setDismissedRevision(null);
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;

    syncAppVersion();

    const connectWs = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/api/ws`);
      ws = socket;

      socket.addEventListener('open', () => {
        reconnectAttempt = 0;
        socket.send(JSON.stringify({ type: 'auth', token }));
      });

      socket.addEventListener('message', (event) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            payload?: AppUpdateState;
          };
          if (msg.type === 'app:version' && msg.payload) {
            setServerAppState(msg.payload);
            if (baselineRevisionRef.current === null) {
              baselineRevisionRef.current = msg.payload.revision;
            } else if (msg.payload.revision > baselineRevisionRef.current) {
              setAvailableUpdate(msg.payload);
            }
          } else if (msg.type === 'app:update_published' && msg.payload) {
            setServerAppState(msg.payload);
            if (
              baselineRevisionRef.current === null ||
              msg.payload.revision > baselineRevisionRef.current
            ) {
              setAvailableUpdate(msg.payload);
              setDismissedRevision(null);
            }
            refreshMe();
            loadOverview();
            setDataSyncKey((k) => k + 1);
          }
        } catch {
          // Ignore malformed server frame
        }
      });

      socket.addEventListener('close', () => {
        if (disposed) return;
        const delayMs = Math.min(15000, 2000 * Math.pow(2, reconnectAttempt));
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
          syncAppVersion();
          connectWs();
        }, delayMs);
      });
    };

    connectWs();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncAppVersion();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [token, syncAppVersion, refreshMe, loadOverview]);

  async function handleImpersonateUser(targetUserId: number) {
    if (!token) return;
    const data = await apiRequest<{ user: AuthUser; impersonatedBy: ImpersonatorInfo }>(
      '/api/auth/impersonate',
      {
        method: 'POST',
        token,
        body: { userId: targetUserId },
      }
    );
    setUser(data.user);
    setImpersonatedBy(data.impersonatedBy);
    setActiveSection('overview');
  }

  async function handleStopImpersonation() {
    if (!token) return;
    setStoppingImpersonation(true);
    try {
      const data = await apiRequest<{ user: AuthUser; impersonatedBy: ImpersonatorInfo | null }>(
        '/api/auth/impersonate/stop',
        {
          method: 'POST',
          token,
        }
      );
      setUser(data.user);
      setImpersonatedBy(data.impersonatedBy ?? null);
      setActiveSection('users');
    } finally {
      setStoppingImpersonation(false);
    }
  }

  async function handleDeleteRecentLog(logId: number) {
    if (!token || user?.roleSlug !== 'administrador') return;
    setDeletingRecentLogId(logId);
    setRecentActivityError(null);
    try {
      await apiRequest(`/api/audit/${logId}`, {
        method: 'DELETE',
        token,
      });
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              recentLogs: prev.recentLogs.filter((item) => item.id !== logId),
            }
          : prev
      );
      await loadOverview();
    } catch (err) {
      setRecentActivityError(
        err instanceof Error ? err.message : 'No se pudo eliminar el registro de actividad.'
      );
    } finally {
      setDeletingRecentLogId(null);
    }
  }

  async function handleClearRecentLogs() {
    if (!token || user?.roleSlug !== 'administrador') return;
    setClearingRecentLogs(true);
    setRecentActivityError(null);
    try {
      await apiRequest('/api/audit', {
        method: 'DELETE',
        token,
      });
      setOverview((prev) => (prev ? { ...prev, recentLogs: [] } : prev));
      setConfirmClearRecentLogs(false);
    } catch (err) {
      setRecentActivityError(
        err instanceof Error ? err.message : 'No se pudo vaciar la actividad reciente.'
      );
    } finally {
      setClearingRecentLogs(false);
    }
  }

  async function refreshBrowserAppCaches(): Promise<boolean> {
    let swUpdated = false;
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        for (const reg of registrations) {
          await reg.update();
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            swUpdated = true;
          }
        }
      } catch {
        // Ignore service worker check errors in restricted contexts
      }
    }

    if (typeof caches !== 'undefined') {
      try {
        const cacheKeys = await caches.keys();
        await Promise.all(
          cacheKeys
            .filter((k) => !k.includes('google-fonts'))
            .map((k) => caches.delete(k))
        );
      } catch {
        // Ignore cache cleanup errors
      }
    }

    return swUpdated;
  }

  async function applyUpdateWithoutLogout(closeUpdateModal = false) {
    if (!token) return;
    setApplyingClientUpdate(true);
    setAppUpdateError(null);
    try {
      await refreshBrowserAppCaches();
      const refreshed = await apiRequest<{
        ok: boolean;
        expiresAt: string;
        user: AuthUser;
        sidebarTitles?: SidebarCustomTitles;
        pendingRegistrationsCount?: number;
        impersonatedBy?: ImpersonatorInfo | null;
        appState: AppUpdateState;
      }>('/api/app/refresh-session', {
        method: 'POST',
        token,
      });

      setUser(refreshed.user);
      if (refreshed.sidebarTitles) {
        setSidebarTitles(refreshed.sidebarTitles);
      }
      setPendingRegistrations(refreshed.pendingRegistrationsCount ?? 0);
      setImpersonatedBy(refreshed.impersonatedBy ?? null);
      setServerAppState(refreshed.appState);
      baselineRevisionRef.current = refreshed.appState.revision;
      setAvailableUpdate(null);
      setDismissedRevision(null);

      await Promise.all([fetchAuthStatus(), loadOverview()]);
      setDataSyncKey((k) => k + 1);

      if (closeUpdateModal) {
        setShowAppUpdateModal(false);
      }
      setClientUpdateNotice(
        `Aplicación actualizada (Rev. #${refreshed.appState.revision} · v${refreshed.appState.appVersion}) sin cerrar tu sesión.`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        setUser(null);
        setImpersonatedBy(null);
        setPendingRegistrations(0);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'No se pudo actualizar la aplicación.';
      if (showAppUpdateModal) {
        setAppUpdateError(message);
      } else {
        setClientUpdateNotice(message);
      }
    } finally {
      setApplyingClientUpdate(false);
    }
  }

  function openAppUpdateModal() {
    setAppUpdateError(null);
    setAppUpdateResult(null);
    setReleaseNotesInput('');
    setKeepSessionOnUpdate(true);
    setShowAppUpdateModal(true);
    setMobileMenuOpen(false);
    syncAppVersion();
  }

  async function handleRunAppUpdate() {
    if (!token || !user) return;
    const isAdminUser =
      user.roleSlug === 'administrador' ||
      user.roleSlug === 'admin' ||
      user.roleSlug.startsWith('administrador-') ||
      user.roleName.trim().toLowerCase() === 'administrador' ||
      user.permissions.includes('roles.manage');
    if (!isAdminUser) return;
    setUpdatingApp(true);
    setAppUpdateError(null);
    try {
      const result = await apiRequest<{
        revision: number;
        updatedAt: string;
        updatedBy: string;
        releaseNotes: string;
        appVersion: string;
        integrityStatus: string;
        tablesPreserved: number;
        totalRowsPreserved: number;
        tableNames: string[];
        notifiedClientsCount: number;
      }>('/api/admin/app-update', {
        method: 'POST',
        token,
        body: { releaseNotes: releaseNotesInput.trim() },
      });

      const swUpdated = await refreshBrowserAppCaches();

      setAppUpdateResult({
        ...result,
        swUpdated,
      });
      setServerAppState({
        revision: result.revision,
        appVersion: result.appVersion,
        updatedAt: result.updatedAt,
        updatedBy: result.updatedBy,
        releaseNotes: result.releaseNotes,
        connectedClients: result.notifiedClientsCount,
      });

      if (keepSessionOnUpdate) {
        baselineRevisionRef.current = result.revision;
        setAvailableUpdate(null);
        setDismissedRevision(null);
        setDataSyncKey((k) => k + 1);
        await Promise.all([fetchAuthStatus(), refreshMe(), loadOverview()]);
      }
    } catch (err) {
      setAppUpdateError(
        err instanceof Error ? err.message : 'No se pudo completar el envío de la actualización.'
      );
    } finally {
      setUpdatingApp(false);
    }
  }

  async function handleLogout() {
    if (token) {
      try {
        await apiRequest('/api/auth/logout', { method: 'POST', token });
      } catch {
        // ignore logout network errors
      }
    }
    baselineRevisionRef.current = null;
    setToken(null);
    setUser(null);
    setImpersonatedBy(null);
    setOverview(null);
    setServerAppState(null);
    setAvailableUpdate(null);
    setDismissedRevision(null);
    setClientUpdateNotice(null);
    setShowAppUpdateModal(false);
    setSidebarTitles({});
    setEditingSidebarTitles(false);
    setSidebarTitleDrafts({});
    setSidebarTitlesError(null);
    setActiveSection('overview');
    fetchAuthStatus();
  }

  function startEditingSidebarTitles() {
    const drafts: SidebarCustomTitles = {};
    for (const meta of SIDEBAR_SECTION_CATALOG) {
      drafts[meta.id] = getSidebarSectionLabel(meta.id, sidebarTitles);
    }
    setSidebarTitleDrafts(drafts);
    setSidebarTitlesError(null);
    setEditingSidebarTitles(true);
  }

  async function handleSaveSidebarTitles(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!token) return;
    setSavingSidebarTitles(true);
    setSidebarTitlesError(null);
    try {
      const nextToSave: SidebarCustomTitles = { ...sidebarTitles };
      for (const meta of SIDEBAR_SECTION_CATALOG) {
        if (Object.prototype.hasOwnProperty.call(sidebarTitleDrafts, meta.id)) {
          const val = (sidebarTitleDrafts[meta.id] ?? '').trim();
          if (!val || val === meta.label) {
            delete nextToSave[meta.id];
          } else {
            nextToSave[meta.id] = val;
          }
        }
      }

      const res = await apiRequest<{ ok: boolean; sidebarTitles: SidebarCustomTitles }>(
        '/api/sidebar-titles',
        {
          method: 'PUT',
          token,
          body: { titles: nextToSave },
        }
      );
      setSidebarTitles(res.sidebarTitles);
      setEditingSidebarTitles(false);
      setSidebarTitleDrafts({});
    } catch (err) {
      setSidebarTitlesError(
        err instanceof Error ? err.message : 'No se pudieron guardar los títulos.'
      );
    } finally {
      setSavingSidebarTitles(false);
    }
  }

  function clearClaimFormParam() {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('claimForm');
      url.searchParams.delete('ch');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setClaimFormRoute(null);
  }

  if (claimFormRoute) {
    return (
      <>
        <PublicClaimFormView
          formToken={claimFormRoute.token}
          initialChannel={claimFormRoute.channel}
          onBackToApp={clearClaimFormParam}
        />
        <OfflineBanner />
      </>
    );
  }

  if (!authStatus) {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Cargando plataforma...
      </div>
    );
  }

  if (!token || !user) {
    return (
      <>
        <AuthScreen
          authStatus={authStatus}
          onAuthenticated={(newToken, newUser) => {
            setToken(newToken);
            setUser(newUser);
            setImpersonatedBy(null);
            setActiveSection('overview');
          }}
          onStatusRefresh={fetchAuthStatus}
        />
        <OfflineBanner />
      </>
    );
  }

  const hasAdminRole =
    user.roleSlug === 'administrador' ||
    user.roleSlug === 'admin' ||
    user.roleSlug.startsWith('administrador-') ||
    user.roleName.trim().toLowerCase() === 'administrador' ||
    user.permissions.includes('roles.manage');

  const effectiveAllowedSections =
    user.allowedSections ?? getEligibleSidebarSections(user.roleSlug, user.permissions);

  const canAccessSection = (sectionId: NavSection): boolean =>
    effectiveAllowedSections.includes(sectionId);

  const navItems: {
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
    badge?: number;
  }[] = [
    {
      id: 'overview',
      label: getSidebarSectionLabel('overview', sidebarTitles),
      icon: LayoutDashboard,
      visible: canAccessSection('overview'),
    },
    {
      id: 'dashboard',
      label: getSidebarSectionLabel('dashboard', sidebarTitles),
      icon: BarChart3,
      visible: user.permissions.includes('db.read') && canAccessSection('dashboard'),
    },
    {
      id: 'database',
      label: getSidebarSectionLabel('database', sidebarTitles),
      icon: Database,
      visible: user.permissions.includes('db.read') && canAccessSection('database'),
    },
    {
      id: 'reports',
      label: getSidebarSectionLabel('reports', sidebarTitles),
      icon: FileSpreadsheet,
      visible: user.permissions.includes('db.read') && canAccessSection('reports'),
    },
    {
      id: 'siloCalculator',
      label: getSidebarSectionLabel('siloCalculator', sidebarTitles),
      icon: Calculator,
      visible: canAccessSection('siloCalculator'),
    },
    {
      id: 'claimsCalls',
      label: getSidebarSectionLabel('claimsCalls', sidebarTitles),
      icon: PhoneCall,
      visible:
        (user.permissions.includes('claims.manage') || user.roleSlug === 'administrador') &&
        canAccessSection('claimsCalls'),
    },
    {
      id: 'users',
      label: getSidebarSectionLabel('users', sidebarTitles),
      icon: Users,
      visible: user.permissions.includes('users.view') && canAccessSection('users'),
    },
    {
      id: 'registrations',
      label: getSidebarSectionLabel('registrations', sidebarTitles),
      icon: UserCheck,
      visible: user.roleSlug === 'administrador' && canAccessSection('registrations'),
      badge: pendingRegistrations,
    },
    {
      id: 'permissions',
      label: getSidebarSectionLabel('permissions', sidebarTitles),
      icon: Shield,
      visible:
        (user.permissions.includes('roles.manage') || user.permissions.includes('users.view')) &&
        canAccessSection('permissions'),
    },
    {
      id: 'audit',
      label: getSidebarSectionLabel('audit', sidebarTitles),
      icon: Activity,
      visible:
        (user.permissions.includes('audit.view') || user.roleSlug === 'administrador') &&
        canAccessSection('audit'),
    },
    {
      id: 'php',
      label: getSidebarSectionLabel('php', sidebarTitles),
      icon: Code2,
      visible: user.permissions.includes('php.export') && canAccessSection('php'),
    },
  ];

  const sectionTitles: Record<NavSection, string> = {
    overview: sidebarTitles.overview?.trim() || 'Resumen general',
    dashboard: sidebarTitles.dashboard?.trim() || 'Dashboard configurable',
    database: sidebarTitles.database?.trim() || 'Base de Datos',
    reports: sidebarTitles.reports?.trim() || 'Generador de reportes',
    siloCalculator: sidebarTitles.siloCalculator?.trim() || 'Calculadora de Silos y Almacenamiento',
    claimsCalls: sidebarTitles.claimsCalls?.trim() || 'Llamada reclamaciones',
    users: sidebarTitles.users?.trim() || 'Gestión de usuarios',
    registrations: sidebarTitles.registrations?.trim() || 'Solicitudes de registro',
    permissions: sidebarTitles.permissions?.trim() || 'Permisos y roles',
    audit: sidebarTitles.audit?.trim() || 'Registro de auditoría',
    php: sidebarTitles.php?.trim() || 'Proyecto PHP PDO',
  };

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex">
      {/* Drawer móvil */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Barra lateral */}
      <aside
        className={`print:hidden fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-slate-200 flex flex-col justify-between safe-top safe-bottom transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0 overflow-y-auto shrink-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-16 px-6 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5 text-slate-950 font-semibold text-base tracking-tight whitespace-nowrap">
              <ShieldCheck className="w-5 h-5 text-blue-700" aria-hidden="true" />
              <span>BaseCore PHP</span>
            </div>
            <div className="flex items-center gap-1">
              {hasAdminRole && !editingSidebarTitles && (
                <button
                  type="button"
                  onClick={startEditingSidebarTitles}
                  title="Editar títulos de la barra lateral"
                  aria-label="Editar títulos de la barra lateral"
                  className="p-1.5 rounded-md text-slate-400 hover:text-blue-700 hover:bg-blue-50 cursor-pointer transition-colors"
                >
                  <Pencil className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900"
                aria-label="Cerrar menú"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {editingSidebarTitles ? (
            <form onSubmit={handleSaveSidebarTitles} className="p-3 space-y-2">
              <div className="px-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-600">
                  Editar títulos de secciones
                </span>
              </div>
              {sidebarTitlesError && (
                <div
                  role="alert"
                  className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-800"
                >
                  {sidebarTitlesError}
                </div>
              )}
              <div className="space-y-1.5">
                {navItems
                  .filter((item) => item.visible)
                  .map((item) => {
                    const Icon = item.icon;
                    const defaultMeta = SIDEBAR_SECTION_CATALOG.find((s) => s.id === item.id);
                    const draftVal = sidebarTitleDrafts[item.id] ?? item.label;
                    const isModified = defaultMeta && draftVal.trim() !== defaultMeta.label;
                    return (
                      <div key={item.id} className="flex items-center gap-1.5">
                        <Icon className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-1" aria-hidden="true" />
                        <input
                          type="text"
                          maxLength={48}
                          value={draftVal}
                          onChange={(e) =>
                            setSidebarTitleDrafts((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          placeholder={defaultMeta?.label ?? item.label}
                          aria-label={`Título para ${defaultMeta?.label ?? item.label}`}
                          className="flex-1 min-w-0 h-8 px-2 rounded-md border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        />
                        {isModified && defaultMeta && (
                          <button
                            type="button"
                            onClick={() =>
                              setSidebarTitleDrafts((prev) => ({
                                ...prev,
                                [item.id]: defaultMeta.label,
                              }))
                            }
                            title={`Restablecer a «${defaultMeta.label}»`}
                            aria-label={`Restablecer ${defaultMeta.label}`}
                            className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100 cursor-pointer shrink-0"
                          >
                            <RotateCcw className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
              <div className="pt-1 flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={savingSidebarTitles}
                  className="flex-1 h-8 px-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{savingSidebarTitles ? 'Guardando...' : 'Guardar'}</span>
                </button>
                <button
                  type="button"
                  disabled={savingSidebarTitles}
                  onClick={() => {
                    setEditingSidebarTitles(false);
                    setSidebarTitlesError(null);
                  }}
                  className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </form>
          ) : (
          <nav className="p-3 space-y-1" aria-label="Navegación principal">
            {navItems
              .filter((item) => item.visible)
              .map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-10 px-3 rounded-lg flex items-center justify-between gap-2 text-sm transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-blue-50 text-blue-800 font-semibold'
                        : 'text-slate-700 hover:bg-slate-100 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.badge === 'number' && item.badge > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-mono font-semibold tabular-nums shrink-0">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
          </nav>
          )}

          <div className="px-3 pt-2 space-y-2">
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <PWAInstallButton variant="sidebar" />
              <button
                type="button"
                onClick={() => {
                  setShowSidebarShareModal(true);
                  setMobileMenuOpen(false);
                }}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium flex items-center gap-3 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Share2 className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                <span>Compartir enlace</span>
              </button>
              {hasAdminRole && (
                <button
                  type="button"
                  onClick={openAppUpdateModal}
                  className="w-full h-10 px-3 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-50 text-blue-900 text-sm font-medium flex items-center gap-3 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <Send className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <span>Enviar actualización</span>
                </button>
              )}
              <button
                type="button"
                disabled={applyingClientUpdate}
                onClick={() => {
                  setMobileMenuOpen(false);
                  void applyUpdateWithoutLogout();
                }}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-sm font-medium flex items-center gap-3 whitespace-nowrap cursor-pointer transition-colors"
              >
                <RefreshCw
                  className={`w-4 h-4 text-blue-700 shrink-0 ${applyingClientUpdate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {applyingClientUpdate ? 'Actualizando...' : 'Actualizar sin cerrar sesión'}
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="px-2">
            <div className="text-sm font-semibold text-slate-900 truncate">{user.fullName}</div>
            <div className="text-xs text-slate-500 truncate">
              {user.roleName} · {user.email || (user.username ? `@${user.username}` : 'Sin correo')}
            </div>
            {impersonatedBy && (
              <div className="mt-1 text-[11px] font-medium text-amber-800 truncate">
                Vista de usuario activa
              </div>
            )}
          </div>
          {impersonatedBy && (
            <button
              type="button"
              disabled={stoppingImpersonation}
              onClick={handleStopImpersonation}
              className="w-full h-9 px-3 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-medium text-amber-950 flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{stoppingImpersonation ? 'Volviendo...' : 'Volver a Administrador'}</span>
            </button>
          )}
          {!impersonatedBy && (
            <button
              type="button"
              onClick={openChangePasswordModal}
              className="w-full h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5 text-slate-500" />
              <span>Cambiar contraseña</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="w-full h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </aside>

      {/* Área principal */}
      <div className="flex-1 min-w-0 flex flex-col">
        {impersonatedBy && (
          <div
            role="status"
            className="print:hidden bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Eye className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>
                Viendo la aplicación como <strong>{user.fullName}</strong> ({user.roleName})
              </span>
              <span className="text-amber-300 hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="text-amber-800 hidden sm:inline">
                Administrador real: {impersonatedBy.fullName}
              </span>
            </div>
            <button
              type="button"
              disabled={stoppingImpersonation}
              onClick={handleStopImpersonation}
              className="h-8 px-3 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{stoppingImpersonation ? 'Volviendo...' : 'Volver a Administrador'}</span>
            </button>
          </div>
        )}

        <header className="print:hidden h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-3 safe-top">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100"
              aria-label="Abrir navegación"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 whitespace-nowrap hidden sm:inline">BaseCore</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-950 truncate">
                {sectionTitles[activeSection]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <span className="hidden md:inline text-xs text-slate-500 whitespace-nowrap">
              Rol: <strong className="font-medium text-slate-800">{user.roleName}</strong>
            </span>
            <PWAInstallButton compact />
            <button
              type="button"
              disabled={applyingClientUpdate}
              onClick={() => void applyUpdateWithoutLogout()}
              title="Actualizar aplicación, vistas y datos sin cerrar sesión"
              className="h-9 px-2.5 sm:px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-blue-700 shrink-0 ${applyingClientUpdate ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden xl:inline">
                {applyingClientUpdate ? 'Actualizando...' : 'Actualizar sin cerrar sesión'}
              </span>
              <span className="xl:hidden">
                {applyingClientUpdate ? 'Actualizando...' : 'Actualizar'}
              </span>
            </button>
            {hasAdminRole && (
              <button
                type="button"
                onClick={openAppUpdateModal}
                title="Enviar actualización de la aplicación para ver las nuevas modificaciones"
                className="h-9 px-2.5 sm:px-3 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100/80 text-blue-900 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Enviar actualización</span>
                <span className="sm:hidden">Publicar</span>
              </button>
            )}
            {user.permissions.includes('php.export') &&
              canAccessSection('php') &&
              activeSection !== 'php' && (
                <button
                  type="button"
                  onClick={() => setActiveSection('php')}
                  className="h-9 px-3 sm:px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  Exportar PHP
                </button>
              )}
          </div>
        </header>

        {clientUpdateNotice && (
          <div
            role="status"
            aria-live="polite"
            className="print:hidden bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 py-2 flex items-center justify-between gap-3 text-xs text-emerald-950"
          >
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span className="truncate font-medium">{clientUpdateNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setClientUpdateNotice(null)}
              aria-label="Cerrar notificación de actualización"
              className="p-1 rounded-md text-emerald-700 hover:text-emerald-950 hover:bg-emerald-100 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {availableUpdate &&
          dismissedRevision !== availableUpdate.revision &&
          !showAppUpdateModal && (
            <div
              role="status"
              aria-live="polite"
              className="print:hidden bg-blue-50 border-b border-blue-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-950"
            >
              <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
                <RefreshCw className="w-4 h-4 text-blue-700 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                <div className="min-w-0">
                  <span className="font-semibold">
                    Nueva actualización disponible (Rev. #{availableUpdate.revision} · v
                    {availableUpdate.appVersion})
                  </span>
                  {availableUpdate.updatedBy && (
                    <span className="text-blue-800"> · Enviada por {availableUpdate.updatedBy}</span>
                  )}
                  {availableUpdate.releaseNotes && (
                    <span className="text-blue-900"> — {availableUpdate.releaseNotes}</span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={applyingClientUpdate}
                  onClick={() => void applyUpdateWithoutLogout()}
                  className="h-8 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${applyingClientUpdate ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>
                    {applyingClientUpdate ? 'Actualizando...' : 'Actualizar sin cerrar sesión'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={applyingClientUpdate}
                  onClick={() => setDismissedRevision(availableUpdate.revision)}
                  className="h-8 px-2.5 rounded-lg border border-blue-200 bg-white hover:bg-blue-100/60 text-blue-900 font-medium whitespace-nowrap cursor-pointer"
                >
                  Más tarde
                </button>
              </div>
            </div>
          )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto safe-bottom">
          {effectiveAllowedSections.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-base font-semibold text-slate-900">
                Sin apartados habilitados en la barra lateral
              </p>
              <p className="mt-1.5 text-sm text-slate-600">
                Un administrador debe habilitar al menos un apartado para tu cuenta ({user.roleName}).
              </p>
            </div>
          ) : null}

          {activeSection === 'overview' && canAccessSection('overview') && (
            <div className="space-y-6">
              {user.roleSlug === 'administrador' &&
                canAccessSection('registrations') &&
                (overview?.users.pending ?? 0) > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm text-amber-950">
                    Tienes{' '}
                    <strong className="font-semibold tabular-nums">
                      {overview?.users.pending}
                    </strong>{' '}
                    solicitud(es) de nuevo registro esperando aprobación del administrador.
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveSection('registrations')}
                    className="h-9 px-3.5 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    Revisar solicitudes
                  </button>
                </div>
              )}

              {user.roleSlug === 'administrador' &&
                canAccessSection('database') &&
                !impersonatedBy &&
                overview?.backupStatus?.isOverdue && (
                  <div className="bg-blue-50 border border-blue-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-sm text-blue-950">
                      El respaldo SQL periódico está pendiente según la frecuencia configurada (
                      <strong>
                        {overview.backupStatus.interval === 'daily'
                          ? 'diaria'
                          : overview.backupStatus.interval === 'weekly'
                            ? 'semanal'
                            : overview.backupStatus.interval === 'monthly'
                              ? 'mensual'
                              : 'manual'}
                      </strong>
                      ).
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenBackupOnDb(true);
                        setActiveSection('database');
                      }}
                      className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      Exportar respaldo SQL
                    </button>
                  </div>
                )}

              {/* Métricas globales */}
              <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Tablas de datos</div>
                  <div className="mt-1.5 text-2xl font-bold text-slate-950 tabular-nums">
                    {loadingOverview ? '—' : overview?.tablesCount ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Registros almacenados</div>
                  <div className="mt-1.5 text-2xl font-bold text-slate-950 tabular-nums">
                    {loadingOverview ? '—' : overview?.totalRows ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Usuarios activos</div>
                  <div className="mt-1.5 text-2xl font-bold text-slate-950 tabular-nums">
                    {loadingOverview ? '—' : overview?.users.active ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Roles configurados</div>
                  <div className="mt-1.5 text-2xl font-bold text-slate-950 tabular-nums">
                    {loadingOverview ? '—' : overview?.rolesCount ?? 0}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Resumen de tablas y accesos */}
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Tablas activas en la base de datos
                    </h2>
                    <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                      {user.permissions.includes('db.read') && canAccessSection('dashboard') && (
                        <button
                          type="button"
                          onClick={() => setActiveSection('dashboard')}
                          className="text-xs font-medium text-slate-700 hover:text-blue-700 cursor-pointer"
                        >
                          Ver dashboard
                        </button>
                      )}
                      {user.permissions.includes('db.read') && canAccessSection('database') && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenBackupOnDb(true);
                            setActiveSection('database');
                          }}
                          className="text-xs font-medium text-slate-700 hover:text-blue-700 cursor-pointer"
                        >
                          Respaldo SQL
                        </button>
                      )}
                      {user.permissions.includes('db.schema') && canAccessSection('database') && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenCreateTableOnDb(true);
                            setActiveSection('database');
                          }}
                          className="text-xs font-medium text-slate-700 hover:text-blue-700 cursor-pointer"
                        >
                          + Insertar tabla
                        </button>
                      )}
                      {user.permissions.includes('db.read') && canAccessSection('database') && (
                        <button
                          type="button"
                          onClick={() => setActiveSection('database')}
                          className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          Abrir explorador
                        </button>
                      )}
                    </div>
                  </div>
                  {!overview || overview.tables.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500">No hay tablas registradas.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                            <th className="px-5 py-2.5">Tabla</th>
                            <th className="px-5 py-2.5 text-right">Columnas</th>
                            <th className="px-5 py-2.5 text-right">Registros</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-sm">
                          {overview.tables.map((t) => (
                            <tr key={t.name} className="hover:bg-slate-50/70">
                              <td className="px-5 py-2.5 font-mono text-xs font-medium text-slate-900">
                                {t.name}
                              </td>
                              <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-600">
                                {t.columnCount}
                              </td>
                              <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900">
                                {t.rowCount}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Permisos de la sesión actual */}
                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Permisos activos de tu cuenta
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Rol: {user.roleName} · {user.permissions.length} permisos concedidos
                    </p>
                    <ul className="mt-4 space-y-2 text-xs text-slate-700">
                      {user.permissions.map((code) => (
                        <li
                          key={code}
                          className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-b-0"
                        >
                          <span className="font-mono text-slate-800">{code}</span>
                          <span className="text-emerald-700 font-medium">Permitido</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>

              {/* Últimos eventos de auditoría si tiene permiso */}
              {user.permissions.includes('audit.view') && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Actividad reciente de seguridad
                    </h2>
                    <div className="flex flex-wrap items-center gap-3">
                      {user.roleSlug === 'administrador' &&
                        overview &&
                        overview.recentLogs.length > 0 &&
                        (confirmClearRecentLogs ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={clearingRecentLogs}
                              onClick={handleClearRecentLogs}
                              className="h-7 px-2.5 rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                            >
                              {clearingRecentLogs ? 'Vaciando...' : 'Confirmar'}
                            </button>
                            <button
                              type="button"
                              disabled={clearingRecentLogs}
                              onClick={() => setConfirmClearRecentLogs(false)}
                              className="h-7 px-2.5 rounded-md border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium whitespace-nowrap cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmClearRecentLogs(true)}
                            className="text-xs font-medium text-red-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Vaciar registros</span>
                          </button>
                        ))}
                      {canAccessSection('audit') && (
                        <button
                          type="button"
                          onClick={() => setActiveSection('audit')}
                          className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          Ver historial completo
                        </button>
                      )}
                    </div>
                  </div>
                  {recentActivityError && (
                    <div
                      role="alert"
                      className="px-5 py-2.5 bg-red-50 border-b border-red-200 text-xs text-red-800 flex items-center justify-between gap-3"
                    >
                      <span>{recentActivityError}</span>
                      <button
                        type="button"
                        onClick={() => setRecentActivityError(null)}
                        className="p-0.5 text-red-700 hover:text-red-950 cursor-pointer"
                        aria-label="Cerrar aviso"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {!overview || overview.recentLogs.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500">Sin actividad reciente.</div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {overview.recentLogs.map((log) => (
                        <div
                          key={log.id}
                          className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="font-mono font-medium text-blue-800 shrink-0">
                              {log.action}
                            </span>
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-800 font-medium truncate">
                              {log.user_email}
                            </span>
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-500 truncate">{log.details || log.target}</span>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="font-mono tabular-nums text-slate-400">
                              {log.created_at}
                            </span>
                            {user.roleSlug === 'administrador' && (
                              <button
                                type="button"
                                disabled={deletingRecentLogId === log.id}
                                onClick={() => handleDeleteRecentLog(log.id)}
                                title="Eliminar registro de actividad"
                                aria-label={`Eliminar registro ${log.action}`}
                                className="p-1 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 disabled:opacity-40 cursor-pointer transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeSection === 'dashboard' && canAccessSection('dashboard') && (
            <DashboardView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              user={user}
              onNavigateToDatabase={() => setActiveSection('database')}
            />
          )}

          {activeSection === 'database' && canAccessSection('database') && (
            <DatabaseView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              user={user}
              openCreateTableInitially={openCreateTableOnDb}
              onCreateTableModalConsumed={() => setOpenCreateTableOnDb(false)}
              openBackupInitially={openBackupOnDb}
              onBackupTabConsumed={() => setOpenBackupOnDb(false)}
            />
          )}
          {activeSection === 'reports' && canAccessSection('reports') && (
            <ReportsView
              key={`${user.id}-${dataSyncKey}`}
              tables={overview?.tables.map((t) => ({ name: t.name, rowCount: t.rowCount, columns: [] })) ?? []}
              token={token}
            />
          )}
          {activeSection === 'siloCalculator' && canAccessSection('siloCalculator') && (
            <SiloCalculatorView key={`${user.id}-${dataSyncKey}`} token={token} />
          )}
          {activeSection === 'claimsCalls' && canAccessSection('claimsCalls') && (
            <ClaimsView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              user={user}
              onNavigateToDatabase={() => {
                setDataSyncKey((k) => k + 1);
                loadOverview();
                setActiveSection('database');
              }}
            />
          )}
          {activeSection === 'users' && canAccessSection('users') && (
            <UsersView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              currentUser={user}
              sidebarTitles={sidebarTitles}
              registrationMode={authStatus.registrationMode}
              sharedInviteUrls={sharedInviteUrls}
              shareLinksVersion={shareLinksVersion}
              onInviteCreatedGlobal={handleInviteCreatedGlobal}
              onImpersonateUser={handleImpersonateUser}
              onOpenRegistrations={() => setActiveSection('registrations')}
              onSidebarAccessChanged={refreshMe}
            />
          )}
          {activeSection === 'registrations' && canAccessSection('registrations') && (
            <RegistrationRequestsView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              currentUser={user}
              onPendingCountChange={setPendingRegistrations}
            />
          )}
          {activeSection === 'permissions' && canAccessSection('permissions') && (
            <PermissionsView
              key={`${user.id}-${dataSyncKey}`}
              token={token}
              currentUser={user}
              sidebarTitles={sidebarTitles}
              onPermissionsChanged={refreshMe}
              onSidebarTitlesChanged={setSidebarTitles}
            />
          )}
          {activeSection === 'audit' && canAccessSection('audit') && (
            <AuditView key={`${user.id}-${dataSyncKey}`} token={token} currentUser={user} />
          )}
          {activeSection === 'php' && canAccessSection('php') && (
            <PhpProjectView key={`${user.id}-${dataSyncKey}`} token={token} currentUser={user} />
          )}
        </main>
      </div>
      <OfflineBanner />
      <ShareLinkModal
        open={showSidebarShareModal}
        onClose={() => setShowSidebarShareModal(false)}
        token={token}
        currentUser={user}
        registrationMode={authStatus.registrationMode}
        onInviteCreated={handleInviteCreatedGlobal}
      />

      {showAppUpdateModal && hasAdminRole && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => {
            if (!updatingApp && !applyingClientUpdate) setShowAppUpdateModal(false);
          }}
        >
          <div
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h3 className="text-base font-semibold text-slate-900">
                  Enviar actualización de la app
                </h3>
              </div>
              <button
                type="button"
                disabled={updatingApp || applyingClientUpdate}
                onClick={() => setShowAppUpdateModal(false)}
                aria-label="Cerrar ventana de actualización"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {appUpdateError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {appUpdateError}
                </div>
              )}

              {appUpdateResult ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-950">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>
                        Actualización Rev. #{appUpdateResult.revision} enviada correctamente
                      </span>
                    </div>
                    <p className="text-xs text-emerald-900 leading-relaxed">
                      Se notificó en tiempo real a{' '}
                      <strong className="font-semibold tabular-nums">
                        {appUpdateResult.notifiedClientsCount} sesión(es) conectada(s)
                      </strong>{' '}
                      para aplicar las nuevas modificaciones sin cerrar ninguna sesión activa,
                      conservando intactas todas las bases de datos, tablas, registros y cuentas
                      existentes.
                    </p>
                    {appUpdateResult.releaseNotes && (
                      <p className="text-xs text-emerald-900 bg-white/80 border border-emerald-200 rounded-lg px-3 py-2">
                        Nota enviada: {appUpdateResult.releaseNotes}
                      </p>
                    )}
                    <div className="pt-2 border-t border-emerald-200 grid grid-cols-2 gap-2 text-xs text-emerald-950 tabular-nums">
                      <div>
                        <span className="block text-[11px] text-emerald-800">Tablas intactas</span>
                        <strong className="font-semibold">{appUpdateResult.tablesPreserved}</strong>
                      </div>
                      <div>
                        <span className="block text-[11px] text-emerald-800">Registros intactos</span>
                        <strong className="font-semibold">
                          {appUpdateResult.totalRowsPreserved}
                        </strong>
                      </div>
                      <div>
                        <span className="block text-[11px] text-emerald-800">Integridad SQLite</span>
                        <strong className="font-semibold uppercase">
                          {appUpdateResult.integrityStatus}
                        </strong>
                      </div>
                      <div>
                        <span className="block text-[11px] text-emerald-800">Versión / Rev.</span>
                        <strong className="font-mono font-semibold">
                          v{appUpdateResult.appVersion} · #{appUpdateResult.revision}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={applyingClientUpdate}
                      onClick={() => setShowAppUpdateModal(false)}
                      className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                    >
                      Cerrar
                    </button>
                    <button
                      type="button"
                      disabled={applyingClientUpdate}
                      onClick={() => void applyUpdateWithoutLogout(true)}
                      className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${applyingClientUpdate ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>
                        {applyingClientUpdate
                          ? 'Actualizando...'
                          : 'Actualizar sin cerrar sesión'}
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Envía en tiempo real una actualización de la aplicación para que todos los
                    usuarios conectados (y este navegador) carguen las nuevas modificaciones{' '}
                    <strong className="text-slate-900">sin cerrar sus sesiones activas</strong>,{' '}
                    <strong className="text-slate-900">
                      dejando completamente intactas las bases de datos, tablas, registros y
                      usuarios ya creados
                    </strong>
                    .
                  </p>

                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 space-y-1.5 text-xs text-slate-700 tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span>Revisión publicada / sesiones activas:</span>
                      <span className="font-mono font-semibold text-slate-900">
                        Rev. #{serverAppState?.revision ?? 1} ·{' '}
                        {serverAppState?.connectedClients ?? 1} conectada(s)
                      </span>
                    </div>
                    {overview && (
                      <div className="flex items-center justify-between gap-2">
                        <span>Bases de datos protegidas:</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {overview.tablesCount} tabla(s) · {overview.totalRows} registro(s)
                        </span>
                      </div>
                    )}
                  </div>

                  <label className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={keepSessionOnUpdate}
                      onChange={(e) => setKeepSessionOnUpdate(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                    <span className="text-xs text-slate-800 leading-snug">
                      <strong className="font-semibold text-slate-900">
                        Actualizar sin cerrar sesión
                      </strong>
                      <span className="block text-[11px] text-slate-600 mt-0.5">
                        Aplica las vistas, permisos y cachés en vivo manteniendo la sesión actual abierta.
                      </span>
                    </span>
                  </label>

                  <div>
                    <label
                      htmlFor="app-update-notes"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Descripción de las modificaciones (opcional)
                    </label>
                    <input
                      id="app-update-notes"
                      type="text"
                      maxLength={240}
                      value={releaseNotesInput}
                      onChange={(e) => setReleaseNotesInput(e.target.value)}
                      placeholder="Ej. Nuevas columnas de dashboard y mejoras de interfaz"
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={updatingApp}
                      onClick={() => setShowAppUpdateModal(false)}
                      className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={updatingApp}
                      onClick={handleRunAppUpdate}
                      className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {updatingApp ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{updatingApp ? 'Enviando...' : 'Enviar actualización'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {showChangePasswordModal && !impersonatedBy && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => {
            if (!changingPassword) setShowChangePasswordModal(false);
          }}
        >
          <div
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h3 className="text-base font-semibold text-slate-900">Cambiar mi contraseña</h3>
              </div>
              <button
                type="button"
                disabled={changingPassword}
                onClick={() => setShowChangePasswordModal(false)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {user.roleSlug === 'administrador' && authStatus.hasEnvPasscode ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 leading-relaxed">
                    El acceso de administrador está gestionado por la configuración del servidor (
                    <span className="font-mono">ADMIN_PASSCODE</span>) y debe actualizarse desde las variables de entorno.
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setShowChangePasswordModal(false)}
                      className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      Entendido
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleChangeOwnPassword} className="space-y-4">
                  {changePasswordError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                    >
                      {changePasswordError}
                    </div>
                  )}

                  {changePasswordSuccess && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
                    >
                      {changePasswordSuccess}
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="own-current-password"
                      className="block text-sm font-medium text-slate-800 mb-1"
                    >
                      Contraseña actual
                    </label>
                    <input
                      id="own-current-password"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={currentPasswordInput}
                      onChange={(e) => setCurrentPasswordInput(e.target.value)}
                      placeholder="Ingresa tu contraseña actual"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="own-new-password"
                      className="block text-sm font-medium text-slate-800 mb-1"
                    >
                      Nueva contraseña
                    </label>
                    <input
                      id="own-new-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={newPasswordInput}
                      onChange={(e) => setNewPasswordInput(e.target.value)}
                      placeholder="Mínimo 8 caracteres, letras y números"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="own-confirm-password"
                      className="block text-sm font-medium text-slate-800 mb-1"
                    >
                      Confirmar nueva contraseña
                    </label>
                    <input
                      id="own-confirm-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmNewPasswordInput}
                      onChange={(e) => setConfirmNewPasswordInput(e.target.value)}
                      placeholder="Repite la nueva contraseña"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={changingPassword}
                      onClick={() => setShowChangePasswordModal(false)}
                      className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer disabled:opacity-50"
                    >
                      Cerrar
                    </button>
                    <button
                      type="submit"
                      disabled={changingPassword}
                      className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                    >
                      {changingPassword ? 'Guardando...' : 'Actualizar contraseña'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
