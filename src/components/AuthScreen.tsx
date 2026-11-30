import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  Share2,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import {
  AuthStatus,
  AuthUser,
  InviteValidationInfo,
  ResetTokenValidationInfo,
} from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthScreenProps {
  authStatus: AuthStatus;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onStatusRefresh: () => void;
}

function clearAuthQueryParams() {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  let changed = false;
  if (url.searchParams.has('invite')) {
    url.searchParams.delete('invite');
    changed = true;
  }
  if (url.searchParams.has('register')) {
    url.searchParams.delete('register');
    changed = true;
  }
  if (url.searchParams.has('reset')) {
    url.searchParams.delete('reset');
    changed = true;
  }
  if (changed) {
    const clean = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, '', clean || '/');
  }
}

function extractResetToken(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (trimmed.includes('reset=')) {
    try {
      const parsed = new URL(trimmed, 'http://localhost');
      const tokenParam = parsed.searchParams.get('reset')?.trim();
      if (tokenParam) return tokenParam;
    } catch {
      // Fallback regex below
    }
    const match = /[?&]reset=([^&#\s]+)/i.exec(trimmed);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]).trim();
      } catch {
        return match[1].trim();
      }
    }
  }
  return trimmed;
}

export function AuthScreen({ authStatus, onAuthenticated, onStatusRefresh }: AuthScreenProps) {
  const [inviteToken, setInviteToken] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('invite')?.trim() ?? '';
  });
  const [resetToken, setResetToken] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('reset')?.trim() ?? '';
  });
  const [wantsDirectRegister] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('register') === '1' || params.get('mode') === 'register';
  });
  const [inviteInfo, setInviteInfo] = useState<InviteValidationInfo | null>(null);
  const [checkingInvite, setCheckingInvite] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(new URLSearchParams(window.location.search).get('invite')?.trim());
  });
  const [resetInfo, setResetInfo] = useState<ResetTokenValidationInfo | null>(null);
  const [checkingReset, setCheckingReset] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(new URLSearchParams(window.location.search).get('reset')?.trim());
  });

  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(() => {
    if (authStatus.needsBootstrap) return 'register';
    if (resetToken) return 'reset';
    if (inviteToken) return 'register';
    if (wantsDirectRegister && authStatus.registrationMode !== 'closed') return 'register';
    return 'login';
  });
  const [forgotTab, setForgotTab] = useState<'request' | 'code'>('request');
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotNote, setForgotNote] = useState('');
  const [manualResetCode, setManualResetCode] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(() => {
    if (
      wantsDirectRegister &&
      !inviteToken &&
      !resetToken &&
      !authStatus.needsBootstrap &&
      authStatus.registrationMode === 'closed'
    ) {
      return 'El registro público está cerrado. Solicita un enlace de invitación a un administrador.';
    }
    return null;
  });
  const [appLinkCopied, setAppLinkCopied] = useState(false);

  const isBootstrap = authStatus.needsBootstrap;

  useEffect(() => {
    if (!inviteToken || isBootstrap) {
      setCheckingInvite(false);
      return;
    }
    let active = true;
    setCheckingInvite(true);
    apiRequest<InviteValidationInfo>(`/api/auth/invite/${encodeURIComponent(inviteToken)}`)
      .then((info) => {
        if (!active) return;
        setInviteInfo(info);
        setMode('register');
      })
      .catch((err) => {
        if (!active) return;
        setInviteInfo(null);
        setInviteToken('');
        clearAuthQueryParams();
        setMode('login');
        setError(
          err instanceof Error
            ? err.message
            : 'El enlace de invitación no es válido o ha caducado.'
        );
      })
      .finally(() => {
        if (active) setCheckingInvite(false);
      });

    return () => {
      active = false;
    };
  }, [inviteToken, isBootstrap]);

  useEffect(() => {
    if (!resetToken || isBootstrap) {
      setCheckingReset(false);
      return;
    }
    let active = true;
    setCheckingReset(true);
    apiRequest<ResetTokenValidationInfo>(
      `/api/auth/reset-password/${encodeURIComponent(resetToken)}`
    )
      .then((info) => {
        if (!active) return;
        setResetInfo(info);
        setMode('reset');
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setResetInfo(null);
        setResetToken('');
        clearAuthQueryParams();
        setMode('login');
        setError(
          err instanceof Error
            ? err.message
            : 'El enlace de recuperación no es válido o ha caducado.'
        );
      })
      .finally(() => {
        if (active) setCheckingReset(false);
      });

    return () => {
      active = false;
    };
  }, [resetToken, isBootstrap]);

  async function handleShareApp() {
    const shareUrl = `${window.location.origin}/`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'BaseCore PHP',
          text: 'Accede a la plataforma BaseCore PHP.',
          url: shareUrl,
        });
        return;
      } catch {
        // Fallback to copy below if cancelled or unavailable
      }
    }
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setAppLinkCopied(true);
      setTimeout(() => setAppLinkCopied(false), 1800);
    }
  }

  async function handleRequestPasswordReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: {
          identifier: forgotIdentifier.trim(),
          note: forgotNote.trim(),
        },
      });
      setNotice(res.message);
      setForgotNote('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo enviar la solicitud de recuperación.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleValidateManualResetCode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const extracted = extractResetToken(manualResetCode);
    if (!extracted) {
      setError('Pega el código o enlace de recuperación que te compartió el administrador.');
      return;
    }
    setSubmitting(true);
    try {
      const info = await apiRequest<ResetTokenValidationInfo>(
        `/api/auth/reset-password/${encodeURIComponent(extracted)}`
      );
      setResetToken(extracted);
      setResetInfo(info);
      setPassword('');
      setConfirmPassword('');
      setMode('reset');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'El código o enlace de recuperación no es válido o ha caducado.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmPasswordReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (password !== confirmPassword) {
      setError('Las contraseñas no coinciden.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: {
          token: resetToken,
          newPassword: password,
        },
      });
      clearAuthQueryParams();
      setResetToken('');
      setResetInfo(null);
      setManualResetCode('');
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setMode('login');
      setNotice(
        res.message || 'Tu contraseña se ha actualizado correctamente. Ya puedes iniciar sesión.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo restablecer la contraseña.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (isBootstrap) {
        const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
          method: 'POST',
          body: { fullName, email, password },
        });
        onStatusRefresh();
        onAuthenticated(res.token, res.user);
        return;
      }

      if (mode === 'register') {
        const res = await apiRequest<{
          token?: string;
          user?: AuthUser;
          pendingApproval?: boolean;
          message?: string;
        }>('/api/auth/register', {
          method: 'POST',
          body: {
            fullName,
            email,
            password,
            ...(inviteToken && inviteInfo ? { inviteToken } : {}),
          },
        });

        clearAuthQueryParams();
        setInviteToken('');
        setInviteInfo(null);

        if (res.pendingApproval) {
          setNotice(
            res.message ||
              'Cuenta registrada. Un administrador debe aprobar tu acceso antes de iniciar sesión.'
          );
          setPassword('');
          setMode('login');
          return;
        }

        if (res.token && res.user) {
          onAuthenticated(res.token, res.user);
        }
        return;
      }

      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: { identifier: email, password },
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la operación.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 grid grid-cols-1 lg:grid-cols-12">
      {/* Columna izquierda informativa */}
      <div className="lg:col-span-7 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 px-5 py-8 sm:px-8 sm:py-12 lg:px-16 lg:py-16 flex flex-col justify-between safe-top">
        <div className="max-w-xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-slate-900 font-semibold text-lg tracking-tight">
              <ShieldCheck className="w-5 h-5 text-blue-700" aria-hidden="true" />
              <span>BaseCore PHP</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleShareApp}
                className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {appLinkCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                    <span>Enlace copiado</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                    <span>Compartir</span>
                  </>
                )}
              </button>
              <PWAInstallButton compact />
            </div>
          </div>

          <h1
            className="mt-10 text-3xl sm:text-4xl font-bold tracking-tight text-slate-950 leading-tight"
            style={{ textWrap: 'balance' }}
          >
            Administración de bases de datos, usuarios y permisos RBAC
          </h1>

          <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-lg">
            Consola unificada para gestionar tablas relacionales, registrar cuentas con cifrado de
            contraseñas seguro, asignar permisos granulares por rol y exportar el proyecto completo en
            PHP 8.2+ con PDO.
          </p>

          <dl className="mt-12 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-8 border-t border-slate-200 pt-8">
            <div>
              <dt className="text-sm font-semibold text-slate-900">Autenticación cifrada</dt>
              <dd className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Hashing con salt aleatorio por usuario y verificación en tiempo constante. En el
                proyecto PHP exportado se utiliza Argon2id con sesiones HttpOnly y protección CSRF.
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-slate-900">Control de acceso RBAC</dt>
              <dd className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Matriz granular de permisos para lectura, edición, diseño de esquema, consultas SQL,
                registro de usuarios y auditoría.
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-slate-900">Explorador y consola SQL</dt>
              <dd className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Operaciones CRUD mediante sentencias preparadas, creación visual de tablas y
                ejecución segura de consultas SELECT.
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-slate-900">Proyecto PHP exportable</dt>
              <dd className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Arquitectura PSR-4 lista para MySQL, PostgreSQL o SQLite con esquemas SQL y descarga
                directa en archivo ZIP.
              </dd>
            </div>
          </dl>
        </div>

        <div className="mt-12 pt-6 border-t border-slate-200 flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <span>PHP 8.2+ PDO</span>
          <span aria-hidden="true">·</span>
          <span>Sentencias preparadas</span>
          <span aria-hidden="true">·</span>
          <span>Control de roles y auditoría</span>
        </div>
      </div>

      {/* Columna derecha de acceso */}
      <div className="lg:col-span-5 px-4 py-8 sm:px-6 sm:py-12 lg:px-14 flex items-center justify-center safe-bottom">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          {isBootstrap ? (
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-blue-700">
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                <span>Configuración inicial del sistema</span>
              </div>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950">
                Crear cuenta de Administrador
              </h2>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                El sistema aún no tiene un administrador asignado. Configura la primera cuenta para
                desbloquear la gestión de base de datos, usuarios y permisos.
              </p>
              {authStatus.hasEnvPasscode && (
                <p className="mt-3 text-xs text-slate-600 bg-slate-100 border border-slate-200 rounded-lg px-3 py-2">
                  Se detectó una clave de administrador configurada en el entorno del servidor;
                  prevalecerá sobre la contraseña ingresada al iniciar sesión.
                </p>
              )}
            </div>
          ) : mode === 'forgot' || mode === 'reset' ? (
            <div>
              <button
                type="button"
                onClick={() => {
                  clearAuthQueryParams();
                  setResetToken('');
                  setResetInfo(null);
                  setError(null);
                  setNotice(null);
                  setPassword('');
                  setConfirmPassword('');
                  setMode('login');
                }}
                className="mb-3 text-xs font-medium text-blue-700 hover:underline inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Volver a iniciar sesión</span>
              </button>

              <h2 className="text-2xl font-bold tracking-tight text-slate-950">
                {mode === 'reset' ? 'Crear nueva contraseña' : 'Recuperar contraseña'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600">
                {mode === 'reset'
                  ? 'Define una nueva contraseña segura para volver a acceder a tu cuenta.'
                  : 'Solicita un enlace de recuperación al administrador o introduce un código de recuperación activo.'}
              </p>

              {checkingReset && (
                <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                  Verificando enlace de recuperación...
                </div>
              )}

              {mode === 'forgot' && (
                <div className="mt-5 grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setForgotTab('request');
                      setError(null);
                    }}
                    className={`h-9 px-3 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      forgotTab === 'request'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Solicitar ayuda
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotTab('code');
                      setError(null);
                      setNotice(null);
                    }}
                    className={`h-9 px-3 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      forgotTab === 'code'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tengo un código
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-slate-950">
                {mode === 'login'
                  ? 'Iniciar sesión'
                  : inviteInfo
                    ? 'Registro por invitación'
                    : 'Registrar nueva cuenta'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600">
                {mode === 'login'
                  ? 'Accede con tu correo electrónico o nombre de usuario y contraseña.'
                  : inviteInfo
                    ? inviteInfo.autoActivate
                      ? `Has recibido una invitación para acceder con el rol ${inviteInfo.roleName}.`
                      : `Has recibido una invitación con el rol ${inviteInfo.roleName} (requiere aprobación final).`
                    : authStatus.registrationMode === 'approval'
                      ? 'Tu solicitud quedará pendiente hasta que un administrador la apruebe.'
                      : 'Crea tu cuenta de acceso con el rol predeterminado del sistema.'}
              </p>

              {checkingInvite && (
                <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                  Verificando enlace de invitación...
                </div>
              )}

              {inviteInfo && mode === 'register' && (
                <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-3 text-xs text-blue-950 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold inline-flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                      <span>Invitación válida</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        clearAuthQueryParams();
                        setInviteToken('');
                        setInviteInfo(null);
                        setMode('login');
                      }}
                      className="text-blue-700 hover:underline font-medium cursor-pointer"
                    >
                      Volver a acceso normal
                    </button>
                  </div>
                  <div className="text-blue-900">
                    Rol: <strong>{inviteInfo.roleName}</strong>
                    {inviteInfo.label ? ` · ${inviteInfo.label}` : ''}
                    {inviteInfo.remainingUses !== null
                      ? ` · Usos restantes: ${inviteInfo.remainingUses}`
                      : ''}
                  </div>
                </div>
              )}

              {(authStatus.registrationMode !== 'closed' || Boolean(inviteInfo)) && (
                <div className="mt-5 grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                    }}
                    className={`h-9 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      mode === 'login'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Iniciar sesión
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError(null);
                      setNotice(null);
                    }}
                    className={`h-9 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      mode === 'register'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Registrarse
                  </button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900"
            >
              {notice}
            </div>
          )}

          {!isBootstrap && mode === 'forgot' ? (
            forgotTab === 'request' ? (
              <form onSubmit={handleRequestPasswordReset} className="mt-6 space-y-4">
                <div>
                  <label
                    htmlFor="forgot-identifier"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Correo electrónico o usuario
                  </label>
                  <input
                    id="forgot-identifier"
                    type="text"
                    required
                    maxLength={120}
                    value={forgotIdentifier}
                    onChange={(e) => setForgotIdentifier(e.target.value)}
                    placeholder="nombre@empresa.com o usuario"
                    autoComplete="username"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="forgot-note"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Nota para el administrador (opcional)
                  </label>
                  <input
                    id="forgot-note"
                    type="text"
                    maxLength={240}
                    value={forgotNote}
                    onChange={(e) => setForgotNote(e.target.value)}
                    placeholder="Ej. Necesito enlace de recuperación por correo o WhatsApp"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? 'Enviando solicitud...' : 'Solicitar cambio de contraseña'}</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleValidateManualResetCode} className="mt-6 space-y-4">
                <div>
                  <label
                    htmlFor="manual-reset-code"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Código o enlace de recuperación
                  </label>
                  <input
                    id="manual-reset-code"
                    type="text"
                    required
                    value={manualResetCode}
                    onChange={(e) => setManualResetCode(e.target.value)}
                    placeholder="Pega el código o URL ?reset=..."
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white font-mono text-xs sm:text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    Solicita este código de un solo uso al administrador en el panel de usuarios.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? 'Verificando código...' : 'Verificar código y continuar'}</span>
                </button>
              </form>
            )
          ) : !isBootstrap && mode === 'reset' ? (
            resetInfo ? (
              <form onSubmit={handleConfirmPasswordReset} className="mt-6 space-y-4">
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950">
                  <div>
                    Cuenta: <strong>{resetInfo.userDisplayName}</strong> ({resetInfo.userIdentifier})
                  </div>
                  <div className="mt-0.5 text-blue-800">
                    Enlace válido hasta {new Date(resetInfo.expiresAt).toLocaleString('es-ES')}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-new-password"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Nueva contraseña
                  </label>
                  <div className="relative">
                    <input
                      id="reset-new-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres, letras y números"
                      autoComplete="new-password"
                      className="w-full h-11 pl-3.5 pr-11 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-confirm-password"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Confirmar nueva contraseña
                  </label>
                  <input
                    id="reset-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repite la nueva contraseña"
                    autoComplete="new-password"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    Usa al menos 8 caracteres combinando letras y números.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? 'Actualizando...' : 'Guardar nueva contraseña'}</span>
                </button>
              </form>
            ) : (
              <div className="mt-6 text-xs text-slate-500">
                {checkingReset ? 'Cargando datos de recuperación...' : 'Validando enlace...'}
              </div>
            )
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {(isBootstrap || mode === 'register') && (
                <div>
                  <label htmlFor="auth-name" className="block text-sm font-medium text-slate-800 mb-1.5">
                    Nombre completo
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ej. Antonio Ortega"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {isBootstrap || mode === 'register'
                    ? 'Correo electrónico'
                    : 'Correo electrónico o usuario'}
                </label>
                <input
                  id="auth-email"
                  type={isBootstrap || mode === 'register' ? 'email' : 'text'}
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={
                    isBootstrap || mode === 'register'
                      ? 'nombre@empresa.com'
                      : 'nombre@empresa.com o usuario'
                  }
                  autoComplete={isBootstrap || mode === 'register' ? 'email' : 'username'}
                  className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-sm font-medium text-slate-800"
                  >
                    Contraseña
                  </label>
                  {!isBootstrap && mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setForgotIdentifier(email);
                        setForgotTab('request');
                        setMode('forgot');
                      }}
                      className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      ¿Olvidaste tu contraseña?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={isBootstrap || mode === 'register' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      isBootstrap || mode === 'register'
                        ? 'Mínimo 8 caracteres, letras y números'
                        : 'Tu contraseña'
                    }
                    autoComplete={mode === 'login' && !isBootstrap ? 'current-password' : 'new-password'}
                    className="w-full h-11 pl-3.5 pr-11 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {(isBootstrap || mode === 'register') && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Usa al menos 8 caracteres combinando letras y números.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                {isBootstrap ? (
                  <>
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                    <span>{submitting ? 'Configurando...' : 'Crear administrador y entrar'}</span>
                  </>
                ) : mode === 'register' ? (
                  <>
                    <UserPlus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {submitting
                        ? 'Registrando...'
                        : (inviteInfo ? !inviteInfo.autoActivate : authStatus.registrationMode === 'approval')
                          ? 'Enviar solicitud de registro'
                          : 'Crear cuenta'}
                    </span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" aria-hidden="true" />
                    <span>{submitting ? 'Verificando...' : 'Entrar al panel'}</span>
                  </>
                )}
              </button>
            </form>
          )}

          {!isBootstrap && mode !== 'forgot' && mode !== 'reset' && authStatus.registrationMode === 'closed' && !inviteInfo && (
            <p className="mt-4 text-xs text-slate-500 text-center">
              El registro público está cerrado. Solicita un enlace de invitación o tu alta a un
              administrador.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
