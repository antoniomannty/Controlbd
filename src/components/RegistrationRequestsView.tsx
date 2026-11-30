import React, { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw, Search, ShieldAlert, UserCheck, UserX, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { AuditLogItem, AuthUser, RegistrationRequestItem, RoleItem } from '../types';

interface RegistrationRequestsViewProps {
  token: string;
  currentUser: AuthUser;
  onPendingCountChange?: (count: number) => void;
}

export function RegistrationRequestsView({
  token,
  currentUser,
  onPendingCountChange,
}: RegistrationRequestsViewProps) {
  const isAdmin = currentUser.roleSlug === 'administrador';

  const [requests, setRequests] = useState<RegistrationRequestItem[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [selectedRoleByUser, setSelectedRoleByUser] = useState<Record<number, number>>({});
  const [registrationMode, setRegistrationMode] = useState<'open' | 'approval' | 'closed'>('open');
  const [defaultRoleSlug, setDefaultRoleSlug] = useState('visor');
  const [recentDecisions, setRecentDecisions] = useState<AuditLogItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState<number | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modal de rechazo con motivo opcional
  const [rejectTarget, setRejectTarget] = useState<RegistrationRequestItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadRequests = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        requests: RegistrationRequestItem[];
        roles: RoleItem[];
        registrationMode: 'open' | 'approval' | 'closed';
        defaultRegisterRoleSlug: string;
        recentDecisions: AuditLogItem[];
      }>('/api/admin/registration-requests', { token });

      setRequests(data.requests);
      setRoles(data.roles);
      setRegistrationMode(data.registrationMode);
      setDefaultRoleSlug(data.defaultRegisterRoleSlug);
      setRecentDecisions(data.recentDecisions);

      const initialRoleMap: Record<number, number> = {};
      for (const req of data.requests) {
        initialRoleMap[req.id] = req.role_id;
      }
      setSelectedRoleByUser(initialRoleMap);
      onPendingCountChange?.(data.requests.length);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron cargar las solicitudes de registro.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin, token, onPendingCountChange]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  async function handleUpdatePolicy(
    nextMode: 'open' | 'approval' | 'closed',
    nextRoleSlug: string
  ) {
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        registrationMode: 'open' | 'approval' | 'closed';
        defaultRegisterRoleSlug: string;
      }>('/api/settings', {
        method: 'PATCH',
        token,
        body: {
          registrationMode: nextMode,
          defaultRegisterRoleSlug: nextRoleSlug,
        },
      });
      setRegistrationMode(res.registrationMode);
      setDefaultRoleSlug(res.defaultRegisterRoleSlug);
      setNotice('Política de registro actualizada correctamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la política.');
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleApprove(item: RegistrationRequestItem) {
    setProcessingId(item.id);
    setError(null);
    setNotice(null);
    const assignedRoleId = selectedRoleByUser[item.id] ?? item.role_id;
    const assignedRoleName =
      roles.find((r) => r.id === assignedRoleId)?.name ?? item.role_name;

    try {
      const res = await apiRequest<{ ok: boolean; pendingCount: number }>(
        `/api/admin/registration-requests/${item.id}/approve`,
        {
          method: 'POST',
          token,
          body: { roleId: assignedRoleId },
        }
      );
      setNotice(
        `Solicitud de "${item.full_name}" aprobada con el rol ${assignedRoleName}. Ya puede iniciar sesión.`
      );
      onPendingCountChange?.(res.pendingCount);
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo aprobar la solicitud.');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleConfirmReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setProcessingId(rejectTarget.id);
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<{ ok: boolean; pendingCount: number }>(
        `/api/admin/registration-requests/${rejectTarget.id}/reject`,
        {
          method: 'POST',
          token,
          body: { reason: rejectReason.trim() },
        }
      );
      setNotice(`Solicitud de "${rejectTarget.full_name}" rechazada y eliminada.`);
      setRejectTarget(null);
      setRejectReason('');
      onPendingCountChange?.(res.pendingCount);
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo rechazar la solicitud.');
    } finally {
      setProcessingId(null);
    }
  }

  if (!isAdmin) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">
          Acceso exclusivo para Administrador
        </p>
        <p className="mt-1.5 text-sm text-slate-600">
          Solo el rol Administrador puede aprobar o rechazar solicitudes de nuevo registro de
          usuario.
        </p>
      </div>
    );
  }

  const filteredRequests = requests.filter((r) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      r.full_name.toLowerCase().includes(q) ||
      (r.email ?? '').toLowerCase().includes(q) ||
      (r.username ?? '').toLowerCase().includes(q) ||
      r.role_name.toLowerCase().includes(q)
    );
  });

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
            aria-label="Cerrar error"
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
            aria-label="Cerrar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Control de política de aprobación */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold text-slate-900">
              Flujo de aprobación para nuevos registros
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Cuando la modalidad está en <strong>Con aprobación</strong>, toda cuenta registrada
              desde la pantalla de acceso queda en espera hasta que el administrador la apruebe y
              confirme su rol.
            </p>
          </div>
          <button
            type="button"
            onClick={loadRequests}
            className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>
        </div>

        {registrationMode !== 'approval' && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>
                Actualmente el registro público está configurado como{' '}
                <strong>{registrationMode === 'open' ? 'Abierto (acceso inmediato)' : 'Cerrado'}</strong>.
                Activa <strong>Con aprobación</strong> para requerir tu revisión antes de dar acceso.
              </span>
            </div>
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => handleUpdatePolicy('approval', defaultRoleSlug)}
              className="h-8 px-3 rounded-md bg-amber-900 hover:bg-amber-950 text-white font-medium whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              Activar aprobación obligatoria
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <span className="block text-xs font-medium text-slate-600 mb-2">
              Modalidad de registro público
            </span>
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
                  disabled={savingPolicy}
                  onClick={() => handleUpdatePolicy(mode, defaultRoleSlug)}
                  className={`h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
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
              htmlFor="req-default-role"
              className="block text-xs font-medium text-slate-600 mb-2"
            >
              Rol sugerido inicial en solicitudes
            </label>
            <select
              id="req-default-role"
              disabled={savingPolicy}
              value={defaultRoleSlug}
              onChange={(e) => handleUpdatePolicy(registrationMode, e.target.value)}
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

      {/* Solicitudes pendientes */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <UserCheck className="w-4 h-4 text-blue-700" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900">
              Solicitudes pendientes de aprobación
            </h3>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-xs font-mono font-semibold text-slate-800 tabular-nums">
              {requests.length}
            </span>
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar solicitante o correo..."
              className="h-9 pl-9 pr-3 w-full rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            <div className="h-11 bg-slate-100 rounded animate-pulse" />
            <div className="h-11 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-900">
              {requests.length === 0
                ? 'No hay solicitudes de registro pendientes.'
                : 'Ninguna solicitud coincide con la búsqueda.'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {requests.length === 0
                ? 'Las nuevas cuentas registradas bajo la modalidad "Con aprobación" aparecerán aquí para su revisión.'
                : 'Prueba limpiando el filtro de búsqueda.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                  <th className="px-5 py-3">Solicitante</th>
                  <th className="px-5 py-3 whitespace-nowrap">Fecha de solicitud</th>
                  <th className="px-5 py-3">Rol a asignar</th>
                  <th className="px-5 py-3 text-right">Decisión</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredRequests.map((item) => {
                  const isBusy = processingId === item.id;
                  const chosenRoleId = selectedRoleByUser[item.id] ?? item.role_id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-slate-900">{item.full_name}</div>
                        <div className="text-xs text-slate-500">
                          {item.email ?? (item.username ? `@${item.username}` : 'Sin correo')}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {item.created_at.replace('T', ' ').slice(0, 16)}
                      </td>
                      <td className="px-5 py-3.5">
                        <select
                          aria-label={`Rol a asignar para ${item.full_name}`}
                          disabled={isBusy}
                          value={chosenRoleId}
                          onChange={(e) =>
                            setSelectedRoleByUser((prev) => ({
                              ...prev,
                              [item.id]: Number(e.target.value),
                            }))
                          }
                          className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        >
                          {roles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleApprove(item)}
                            className="h-8 px-3 rounded-md bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{isBusy ? 'Procesando...' : 'Aprobar'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectTarget(item);
                              setRejectReason('');
                            }}
                            className="h-8 px-3 rounded-md border border-red-200 hover:bg-red-50 disabled:opacity-50 text-red-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <UserX className="w-3.5 h-3.5" />
                            <span>Rechazar</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Historial reciente de decisiones de registro */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Historial reciente de registros y decisiones
          </h3>
        </div>
        {recentDecisions.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            Aún no hay movimientos registrados sobre solicitudes de acceso.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {recentDecisions.map((log) => (
              <div
                key={log.id}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    className={`font-mono font-medium ${
                      log.action === 'registration.approve'
                        ? 'text-emerald-700'
                        : log.action === 'registration.reject'
                          ? 'text-red-700'
                          : 'text-blue-800'
                    }`}
                  >
                    {log.action}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-medium text-slate-900">{log.user_email}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-600">{log.details}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-400">{log.created_at}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Modal confirmar rechazo */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Rechazar solicitud de registro
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmReject} className="p-6 space-y-4">
              <p className="text-sm text-slate-600">
                Se rechazará y eliminará la solicitud pendiente de{' '}
                <strong className="text-slate-900">{rejectTarget.full_name}</strong> (
                {rejectTarget.email ??
                  (rejectTarget.username ? `@${rejectTarget.username}` : 'sin correo')}
                ). El evento quedará registrado en la auditoría.
              </p>
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Motivo del rechazo (opcional)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Ej. Dominio de correo no autorizado"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={processingId === rejectTarget.id}
                  className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {processingId === rejectTarget.id ? 'Rechazando...' : 'Rechazar solicitud'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
