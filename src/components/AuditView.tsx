import React, { useEffect, useState } from 'react';
import { RefreshCw, Search, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { AuditLogItem, AuthUser } from '../types';

interface AuditViewProps {
  token: string;
  currentUser: AuthUser;
}

export function AuditView({ token, currentUser }: AuditViewProps) {
  const isAdmin = currentUser.roleSlug === 'administrador';
  const canView = currentUser.permissions.includes('audit.view') || isAdmin;

  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deletingSelected, setDeletingSelected] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  async function loadLogs() {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ logs: AuditLogItem[]; totalCount?: number }>('/api/audit', {
        token,
      });
      setLogs(data.logs);
      setTotalCount(data.totalCount ?? data.logs.length);
      setSelectedIds((prev) => prev.filter((id) => data.logs.some((l) => l.id === id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la auditoría.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLogs();
  }, [token]);

  async function handleDeleteLog(logId: number) {
    if (!isAdmin) return;
    setDeletingId(logId);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/audit/${logId}`, {
        method: 'DELETE',
        token,
      });
      setLogs((prev) => prev.filter((item) => item.id !== logId));
      setSelectedIds((prev) => prev.filter((id) => id !== logId));
      setTotalCount((prev) => Math.max(0, prev - 1));
      setNotice('Registro de auditoría eliminado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el registro.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleDeleteSelected() {
    if (!isAdmin || selectedIds.length === 0) return;
    setDeletingSelected(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{ deletedCount: number; deletedIds: number[] }>(
        '/api/audit/bulk-delete',
        {
          method: 'POST',
          token,
          body: { ids: selectedIds },
        }
      );
      const removedSet = new Set(data.deletedIds ?? selectedIds);
      setLogs((prev) => prev.filter((item) => !removedSet.has(item.id)));
      setSelectedIds([]);
      setTotalCount((prev) => Math.max(0, prev - (data.deletedCount ?? removedSet.size)));
      setNotice(`Se eliminaron ${data.deletedCount ?? removedSet.size} registro(s) de auditoría.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron eliminar los registros seleccionados.'
      );
    } finally {
      setDeletingSelected(false);
    }
  }

  async function handleClearAllLogs() {
    if (!isAdmin) return;
    setClearingAll(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{ deletedCount?: number }>('/api/audit', {
        method: 'DELETE',
        token,
      });
      setLogs([]);
      setSelectedIds([]);
      setTotalCount(0);
      setConfirmClearAll(false);
      setNotice(
        `Historial de auditoría vaciado (${data.deletedCount ?? 0} registro(s) eliminados).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo vaciar el historial.');
    } finally {
      setClearingAll(false);
    }
  }

  if (!canView) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido a Auditoría</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({currentUser.roleName}) no incluye el permiso{' '}
          <span className="font-mono">audit.view</span>.
        </p>
      </div>
    );
  }

  const filtered = logs.filter((l) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      l.user_email.toLowerCase().includes(q) ||
      l.action.toLowerCase().includes(q) ||
      l.target.toLowerCase().includes(q) ||
      l.details.toLowerCase().includes(q)
    );
  });

  const filteredIds = filtered.map((l) => l.id);
  const allFilteredSelected =
    filteredIds.length > 0 && filteredIds.every((id) => selectedIds.includes(id));

  function toggleSelectAllFiltered() {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredIds);
      setSelectedIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  }

  function toggleSelectRow(id: number) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-full sm:w-80">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar eventos por usuario, acción o recurso..."
            className="h-9 pl-9 pr-3 w-full rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && selectedIds.length > 0 && (
            <button
              type="button"
              disabled={deletingSelected}
              onClick={handleDeleteSelected}
              className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-xs font-medium text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer tabular-nums"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>
                {deletingSelected
                  ? 'Eliminando...'
                  : `Eliminar seleccionados (${selectedIds.length})`}
              </span>
            </button>
          )}

          {isAdmin && logs.length > 0 && (
            confirmClearAll ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={handleClearAllLogs}
                  className="h-9 px-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-xs font-medium text-white whitespace-nowrap cursor-pointer"
                >
                  {clearingAll ? 'Vaciando...' : 'Confirmar vaciado'}
                </button>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="h-9 px-3.5 rounded-lg border border-red-200 hover:bg-red-50 text-xs font-medium text-red-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Vaciar historial</span>
              </button>
            )
          )}

          <button
            type="button"
            onClick={loadLogs}
            className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="m-5 mb-0 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1 text-red-700 hover:text-red-950 cursor-pointer"
            aria-label="Cerrar error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="m-5 mb-0 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center justify-between gap-3"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 text-emerald-700 hover:text-emerald-950 cursor-pointer"
            aria-label="Cerrar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="p-5 space-y-2.5">
          <div className="h-9 bg-slate-100 rounded animate-pulse" />
          <div className="h-9 bg-slate-100 rounded animate-pulse" />
          <div className="h-9 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-12 text-center text-sm text-slate-500">
          {logs.length === 0
            ? 'No hay registros de auditoría almacenados.'
            : 'No hay eventos registrados que coincidan con el filtro.'}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                  {isAdmin && (
                    <th className="pl-5 pr-2 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        aria-label="Seleccionar todos los registros visibles"
                        className="rounded border-slate-300 text-blue-700 cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="px-5 py-3 whitespace-nowrap">Fecha (UTC)</th>
                  <th className="px-5 py-3">Usuario</th>
                  <th className="px-5 py-3">Acción</th>
                  <th className="px-5 py-3">Recurso</th>
                  <th className="px-5 py-3">Detalle</th>
                  {isAdmin && <th className="px-5 py-3 text-right whitespace-nowrap">Acción</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((log) => {
                  const isSelected = selectedIds.includes(log.id);
                  return (
                    <tr
                      key={log.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      {isAdmin && (
                        <td className="pl-5 pr-2 py-2.5 w-10">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectRow(log.id)}
                            aria-label={`Seleccionar registro ${log.action}`}
                            className="rounded border-slate-300 text-blue-700 cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {log.created_at}
                      </td>
                      <td className="px-5 py-2.5 text-slate-900 font-medium">{log.user_email}</td>
                      <td className="px-5 py-2.5 font-mono text-blue-800">{log.action}</td>
                      <td className="px-5 py-2.5 font-mono text-slate-700">{log.target}</td>
                      <td className="px-5 py-2.5 text-slate-600 max-w-xs truncate" title={log.details}>
                        {log.details || '—'}
                      </td>
                      {isAdmin && (
                        <td className="px-5 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={deletingId === log.id}
                            onClick={() => handleDeleteLog(log.id)}
                            title="Eliminar registro de auditoría"
                            aria-label={`Eliminar registro ${log.action}`}
                            className="px-2.5 py-1 rounded-md border border-transparent hover:border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40 inline-flex items-center gap-1 text-xs font-medium cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{deletingId === log.id ? 'Eliminando...' : 'Eliminar'}</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/40 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <span>
              Mostrando {filtered.length} de {totalCount} registro(s)
            </span>
            {isAdmin && selectedIds.length > 0 && (
              <span className="font-medium text-slate-700">
                {selectedIds.length} seleccionado(s)
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
