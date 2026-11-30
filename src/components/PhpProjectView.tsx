import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderOpen } from 'lucide-react';
import { apiRequest, downloadProtectedFile } from '../lib/api';
import { AuthUser, PhpDriver, PhpProjectFile } from '../types';

interface PhpProjectViewProps {
  token: string;
  currentUser: AuthUser;
}

export function PhpProjectView({ token, currentUser }: PhpProjectViewProps) {
  const canExport = currentUser.permissions.includes('php.export');
  const [driver, setDriver] = useState<PhpDriver>('mysql');
  const [files, setFiles] = useState<PhpProjectFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('src/Security/Auth.php');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canExport) return;
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ driver: PhpDriver; files: PhpProjectFile[] }>(
      `/api/php-project/files?driver=${driver}`,
      { token }
    )
      .then((res) => {
        if (!active) return;
        setFiles(res.files);
        if (!res.files.some((f) => f.path === selectedPath) && res.files[0]) {
          setSelectedPath(res.files[0].path);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Error al cargar los archivos PHP.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [driver, token, canExport]);

  async function handleDownloadZip() {
    setDownloading(true);
    setError(null);
    try {
      await downloadProtectedFile(
        `/api/php-project/download?driver=${driver}`,
        `basecore-php-${driver}.zip`,
        token
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar el paquete ZIP.');
    } finally {
      setDownloading(false);
    }
  }

  async function handleCopy(content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('No se pudo copiar al portapapeles.');
    }
  }

  if (!canExport) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido a Proyecto PHP</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({currentUser.roleName}) no incluye el permiso{' '}
          <span className="font-mono">php.export</span>.
        </p>
      </div>
    );
  }

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {/* Cabecera de exportación */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Código fuente PHP 8.2+ (PSR-4 y PDO)
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Proyecto completo listo para servidor PHP con autenticación Argon2id, middleware RBAC,
            protección CSRF y sentencias preparadas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['mysql', 'MySQL / MariaDB'],
                ['pgsql', 'PostgreSQL'],
                ['sqlite', 'SQLite'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDriver(key)}
                className={`h-8 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  driver === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadZip}
            className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>{downloading ? 'Generando ZIP...' : 'Descargar proyecto (.zip)'}</span>
          </button>
        </div>
      </div>

      {/* Explorador de archivos y visor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2 text-sm font-semibold text-slate-900">
            <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" />
            <span>Estructura del proyecto</span>
          </div>
          {loading ? (
            <div className="p-4 space-y-2">
              <div className="h-8 bg-slate-100 rounded animate-pulse" />
              <div className="h-8 bg-slate-100 rounded animate-pulse" />
              <div className="h-8 bg-slate-100 rounded animate-pulse" />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {files.map((file) => {
                const selected = file.path === activeFile?.path;
                return (
                  <li key={file.path}>
                    <button
                      type="button"
                      onClick={() => setSelectedPath(file.path)}
                      className={`w-full px-4 py-2.5 text-left flex items-center gap-2.5 text-xs transition-colors cursor-pointer ${
                        selected
                          ? 'bg-blue-50/70 text-blue-800 font-semibold'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <FileCode2 className="w-4 h-4 shrink-0 opacity-70" aria-hidden="true" />
                      <span className="font-mono truncate">{file.path}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {activeFile ? (
            <>
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-sm font-semibold text-slate-900">
                    {activeFile.path}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">{activeFile.description}</div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(activeFile.content)}
                  className="h-8 px-3 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar código</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto max-h-[620px]">
                <code>{activeFile.content}</code>
              </pre>
            </>
          ) : (
            <div className="p-8 text-center text-sm text-slate-500">
              Selecciona un archivo para inspeccionar su contenido.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
