import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Link2, Mail, Share2, UserPlus, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { buildRegistrationEmailContent, buildRegistrationMailtoUrl } from '../lib/shareEmail';
import { AuthUser, RoleItem, ShareLinkItem } from '../types';

interface ShareLinkModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
  currentUser: AuthUser;
  roles?: RoleItem[];
  registrationMode?: 'open' | 'approval' | 'closed';
  onInviteCreated?: (link: ShareLinkItem, fullUrl: string) => void;
}

export function ShareLinkModal({
  open,
  onClose,
  token,
  currentUser,
  roles: passedRoles,
  registrationMode = 'open',
  onInviteCreated,
}: ShareLinkModalProps) {
  const canInvite = currentUser.permissions.includes('users.create');
  const canManageRoles = currentUser.permissions.includes('roles.manage');

  const [tab, setTab] = useState<'invite' | 'direct'>(canInvite ? 'invite' : 'direct');
  const [roles, setRoles] = useState<RoleItem[]>(passedRoles ?? []);
  const [loadingRoles, setLoadingRoles] = useState(false);

  const [label, setLabel] = useState('');
  const [roleId, setRoleId] = useState<number>(0);
  const [autoActivate, setAutoActivate] = useState(true);
  const [maxUses, setMaxUses] = useState<string>('1');
  const [expiresInHours, setExpiresInHours] = useState<string>('168');

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [generatedSummary, setGeneratedSummary] = useState<string | null>(null);
  const [generatedMeta, setGeneratedMeta] = useState<{
    label: string;
    roleName: string;
    autoActivate: boolean;
  } | null>(null);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [copiedKey, setCopiedKey] = useState<'invite' | 'invite-message' | 'direct' | 'register' | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(canInvite ? 'invite' : 'direct');
    setError(null);
  }, [open, canInvite]);

  useEffect(() => {
    if (passedRoles && passedRoles.length > 0) {
      setRoles(passedRoles);
      setRoleId((prev) => {
        if (prev && passedRoles.some((r) => r.id === prev)) return prev;
        return (passedRoles.find((r) => r.slug === 'visor') ?? passedRoles[0]).id;
      });
    }
  }, [passedRoles]);

  useEffect(() => {
    if (!open || !canInvite) return;
    if (passedRoles && passedRoles.length > 0) return;

    let active = true;
    setLoadingRoles(true);
    apiRequest<{ roles: RoleItem[] }>('/api/roles', { token })
      .then((res) => {
        if (!active) return;
        setRoles(res.roles);
        if (res.roles.length > 0) {
          const def = res.roles.find((r) => r.slug === 'visor') ?? res.roles[0];
          setRoleId(def.id);
        }
      })
      .catch(() => {
        // Ignore if role endpoint is unavailable
      })
      .finally(() => {
        if (active) setLoadingRoles(false);
      });

    return () => {
      active = false;
    };
  }, [open, canInvite, passedRoles, token]);

  if (!open || typeof document === 'undefined') return null;

  const baseUrl = window.location.origin;
  const directUrl = `${baseUrl}/`;
  const publicRegisterUrl = `${baseUrl}/?register=1`;
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function copyText(
    value: string,
    key: 'invite' | 'invite-message' | 'direct' | 'register'
  ) {
    setError(null);
    const copied = await copyToClipboard(value);
    if (copied) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } else {
      setError('No se pudo copiar el enlace al portapapeles.');
    }
  }

  async function handleNativeShare(urlToShare: string, title: string, text: string) {
    if (!canNativeShare) return;
    try {
      await navigator.share({ title, text, url: urlToShare });
    } catch {
      // User cancelled native share sheet
    }
  }

  async function handleGenerateInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!roleId) {
      setError('Selecciona un rol para el enlace de registro.');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await apiRequest<{ rawToken: string; link: ShareLinkItem }>('/api/share-links', {
        method: 'POST',
        token,
        body: {
          linkType: 'invite',
          label: label.trim(),
          roleId,
          autoActivate,
          maxUses: maxUses === 'unlimited' ? null : Number(maxUses),
          expiresInHours: expiresInHours === 'never' ? null : Number(expiresInHours),
        },
      });
      const fullUrl = `${baseUrl}/?invite=${encodeURIComponent(res.rawToken)}`;
      const selectedRole = roles.find((r) => r.id === roleId)?.name ?? 'Asignado';
      const usesLabel = maxUses === 'unlimited' ? 'usos ilimitados' : `${maxUses} uso(s)`;
      const trimmedLabel = label.trim();
      setGeneratedUrl(fullUrl);
      setGeneratedSummary(
        `Rol ${selectedRole} · ${autoActivate ? 'activación automática' : 'requiere aprobación'} · ${usesLabel}`
      );
      setGeneratedMeta({
        label: trimmedLabel,
        roleName: selectedRole,
        autoActivate,
      });
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedLabel)) {
        setRecipientEmail(trimmedLabel);
      }
      setLabel('');
      onInviteCreated?.(res.link, fullUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo generar el enlace.');
    } finally {
      setCreating(false);
    }
  }

  const availableRoles = roles.filter((r) => canManageRoles || r.slug !== 'administrador');

  return createPortal(
    <div
      className="fixed inset-0 z-[70] bg-slate-950/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
            <h3 className="text-base font-semibold text-slate-900">
              Compartir aplicación y enlaces de registro
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana para compartir"
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            {canInvite && (
              <button
                type="button"
                onClick={() => {
                  setTab('invite');
                  setError(null);
                }}
                className={`h-8 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  tab === 'invite'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Enlace de registro
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setTab('direct');
                setError(null);
              }}
              className={`h-8 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'direct' || !canInvite
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              } ${!canInvite ? 'col-span-2' : ''}`}
            >
              Compartir aplicación
            </button>
          </div>
        </div>

        <div className="p-6 space-y-4 max-h-[78vh] overflow-y-auto">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
            >
              {error}
            </div>
          )}

          {tab === 'invite' && canInvite ? (
            <div className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Genera un enlace único de registro de usuario con rol preasignado, límite de usos y
                caducidad. Funciona incluso si el registro público está cerrado.
              </p>

              <form onSubmit={handleGenerateInvite} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Etiqueta o destinatario (opcional)
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Ej. Invitación equipo contabilidad"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Rol asignado
                    </label>
                    <select
                      value={roleId}
                      disabled={loadingRoles || availableRoles.length === 0}
                      onChange={(e) => setRoleId(Number(e.target.value))}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      {availableRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Límite de usos
                    </label>
                    <select
                      value={maxUses}
                      onChange={(e) => setMaxUses(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="1">1 uso (individual)</option>
                      <option value="5">5 usos</option>
                      <option value="10">10 usos</option>
                      <option value="25">25 usos</option>
                      <option value="unlimited">Usos ilimitados</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Caducidad
                    </label>
                    <select
                      value={expiresInHours}
                      onChange={(e) => setExpiresInHours(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="24">24 horas</option>
                      <option value="168">7 días</option>
                      <option value="720">30 días</option>
                      <option value="never">Sin caducidad</option>
                    </select>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoActivate}
                    onChange={(e) => setAutoActivate(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-700"
                  />
                  <span className="text-xs leading-relaxed">
                    <span className="block font-semibold text-slate-900">
                      Activar cuenta automáticamente
                    </span>
                    <span className="block text-slate-500">
                      Si se desmarca, los usuarios registrados mediante este enlace pasarán a la cola
                      de aprobación del administrador.
                    </span>
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={creating || loadingRoles}
                  className="w-full h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{creating ? 'Generando enlace...' : 'Generar enlace de registro'}</span>
                </button>
              </form>

              {generatedUrl && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
                  <div className="text-xs font-semibold text-emerald-950">
                    Enlace de registro listo para compartir
                  </div>
                  {generatedSummary && (
                    <div className="text-[11px] text-emerald-900">{generatedSummary}</div>
                  )}
                  <div className="p-2.5 rounded-lg bg-white border border-emerald-200 font-mono text-[11px] text-slate-800 break-all select-all">
                    {generatedUrl}
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-emerald-950 mb-1">
                      Correo del destinatario (opcional para envío directo)
                    </label>
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="usuario@empresa.com"
                      className="w-full h-8 px-2.5 rounded-md border border-emerald-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText(generatedUrl, 'invite')}
                      className="h-8 px-3 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'invite' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Enlace copiado</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar enlace</span>
                        </>
                      )}
                    </button>

                    <a
                      href={buildRegistrationMailtoUrl({
                        to: recipientEmail,
                        url: generatedUrl,
                        senderName: currentUser.fullName,
                        label: generatedMeta?.label,
                        roleName: generatedMeta?.roleName,
                        autoActivate: generatedMeta?.autoActivate,
                        isInvite: true,
                      })}
                      className="h-8 px-3 rounded-md border border-emerald-300 bg-white hover:bg-emerald-100 text-emerald-950 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Enviar por correo</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        const emailMsg = buildRegistrationEmailContent({
                          url: generatedUrl,
                          senderName: currentUser.fullName,
                          label: generatedMeta?.label,
                          roleName: generatedMeta?.roleName,
                          autoActivate: generatedMeta?.autoActivate,
                          isInvite: true,
                        });
                        copyText(`Asunto: ${emailMsg.subject}\n\n${emailMsg.body}`, 'invite-message');
                      }}
                      className="h-8 px-3 rounded-md border border-emerald-300 bg-white hover:bg-emerald-100 text-emerald-950 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'invite-message' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Mensaje copiado</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar mensaje</span>
                        </>
                      )}
                    </button>

                    {canNativeShare && (
                      <button
                        type="button"
                        onClick={() =>
                          handleNativeShare(
                            generatedUrl,
                            'Registro en BaseCore PHP',
                            'Crea tu cuenta en BaseCore PHP usando este enlace de registro.'
                          )
                        }
                        className="h-8 px-3 rounded-md border border-emerald-300 bg-white hover:bg-emerald-100 text-emerald-950 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Compartir</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Comparte el enlace de acceso general de la aplicación o el enlace directo al
                formulario de registro público.
              </p>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="text-xs font-medium text-slate-700">
                  Enlace principal de la aplicación
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200 font-mono text-xs text-slate-900 break-all select-all">
                  {directUrl}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyText(directUrl, 'direct')}
                    className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {copiedKey === 'direct' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Enlace copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copiar enlace</span>
                      </>
                    )}
                  </button>

                  {canNativeShare && (
                    <button
                      type="button"
                      onClick={() =>
                        handleNativeShare(
                          directUrl,
                          'BaseCore PHP',
                          'Accede a la plataforma BaseCore PHP desde este enlace.'
                        )
                      }
                      className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Compartir</span>
                    </button>
                  )}
                </div>
              </div>

              {registrationMode !== 'closed' ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div>
                    <div className="text-xs font-medium text-slate-700">
                      Enlace directo al registro público
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {registrationMode === 'approval'
                        ? 'Abre la pestaña de registro (requiere aprobación de administrador).'
                        : 'Abre directamente el formulario para crear una nueva cuenta.'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white border border-slate-200 font-mono text-xs text-slate-900 break-all select-all">
                    {publicRegisterUrl}
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Correo destinatario (opcional)
                    </label>
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="usuario@empresa.com"
                      className="w-full h-8 px-2.5 rounded-md border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText(publicRegisterUrl, 'register')}
                      className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'register' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Enlace copiado</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar enlace de registro</span>
                        </>
                      )}
                    </button>

                    <a
                      href={buildRegistrationMailtoUrl({
                        to: recipientEmail,
                        url: publicRegisterUrl,
                        senderName: currentUser.fullName,
                        isInvite: false,
                      })}
                      className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Enviar por correo</span>
                    </a>

                    {canNativeShare && (
                      <button
                        type="button"
                        onClick={() =>
                          handleNativeShare(
                            publicRegisterUrl,
                            'Registro en BaseCore PHP',
                            'Regístrate en BaseCore PHP usando este enlace.'
                          )
                        }
                        className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Compartir</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                  El registro público está cerrado. {canInvite ? 'Usa la pestaña "Enlace de registro" para crear invitaciones personalizadas.' : 'Solo un administrador o gestor autorizado puede emitir enlaces de registro.'}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
