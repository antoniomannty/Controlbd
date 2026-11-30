import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  MonitorSmartphone,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  variant?: 'default' | 'sidebar';
  onAction?: () => void;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
  variant = 'default',
  onAction,
}: PWAInstallButtonProps) {
  const { canPromptInstall, isIOS, isInIframe, isInstalled, triggerInstall } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (isInstalled) return null;

  async function handleClick() {
    if (canPromptInstall) {
      const outcome = await triggerInstall();
      if (outcome !== 'unavailable') {
        onAction?.();
        return;
      }
    }
    setShowGuide(true);
  }

  async function handleCopyUrl() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Clipboard might be restricted in some environments
    }
  }

  const currentUrl = typeof window !== 'undefined' ? window.location.href : '/';
  const label = isIOS ? 'Instalar en iOS' : 'Instalar aplicación';

  const modal =
    showGuide && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[70] bg-slate-950/40 flex items-center justify-center p-4"
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <MonitorSmartphone className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Instalar BaseCore PHP en tu dispositivo
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Cerrar instrucciones de instalación"
                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs text-slate-700 leading-relaxed">
                {isInIframe && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 space-y-2.5 text-amber-950">
                    <p className="font-medium">
                      Estás viendo la aplicación dentro de una vista previa incrustada.
                    </p>
                    <p className="text-amber-900">
                      Para que tu navegador muestre el diálogo directo de instalación, abre primero
                      la aplicación en su propia pestaña:
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <a
                        href={currentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-8 px-3 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Abrir en pestaña nueva</span>
                      </a>
                      <button
                        type="button"
                        onClick={handleCopyUrl}
                        className="h-8 px-3 rounded-md border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        {copiedUrl ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                            <span>Enlace copiado</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Copiar enlace</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {isIOS ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                      <Smartphone className="w-4 h-4 text-blue-700" aria-hidden="true" />
                      <span>En iPhone y iPad (Safari):</span>
                    </div>
                    <ol className="list-decimal list-inside space-y-1.5 text-slate-600">
                      <li>
                        Pulsa el botón{' '}
                        <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                          Compartir{' '}
                          <Share className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                        </span>{' '}
                        en la barra de Safari.
                      </li>
                      <li>
                        Desliza hacia abajo y elige{' '}
                        <strong className="text-slate-900">Añadir a pantalla de inicio</strong>.
                      </li>
                      <li>
                        Pulsa <strong className="text-slate-900">Añadir</strong> para abrirla como
                        app independiente.
                      </li>
                    </ol>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <p className="font-semibold text-slate-900 mb-1">
                        Windows, macOS y Linux (Chrome / Edge / Brave):
                      </p>
                      <p className="text-slate-600">
                        Pulsa el icono de instalación en la derecha de la barra de direcciones o
                        abre el menú del navegador y selecciona{' '}
                        <strong className="text-slate-900">Instalar BaseCore PHP</strong>.
                      </p>
                    </div>
                    <div className="border-t border-slate-100 pt-2.5">
                      <p className="font-semibold text-slate-900 mb-1">macOS (Safari 17+):</p>
                      <p className="text-slate-600">
                        En la barra superior, ve a{' '}
                        <strong className="text-slate-900">Archivo → Añadir al Dock</strong>.
                      </p>
                    </div>
                    <div className="border-t border-slate-100 pt-2.5">
                      <p className="font-semibold text-slate-900 mb-1">Android (Chrome / Edge):</p>
                      <p className="text-slate-600">
                        Abre el menú <strong className="text-slate-900">⋮</strong> y selecciona{' '}
                        <strong className="text-slate-900">Instalar aplicación</strong>.
                      </p>
                    </div>
                  </div>
                )}

                <div className="pt-2 flex justify-end border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowGuide(false)}
                    className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer"
                  >
                    Entendido
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  if (variant === 'sidebar') {
    return (
      <>
        <button
          type="button"
          onClick={handleClick}
          title="Instalar BaseCore PHP como aplicación independiente"
          className="w-full h-10 px-3 rounded-lg border border-blue-200 bg-blue-50/80 hover:bg-blue-100/80 text-blue-800 text-sm font-medium flex items-center gap-3 whitespace-nowrap cursor-pointer transition-colors"
        >
          <Download className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </button>
        {modal}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Instalar BaseCore PHP como aplicación en tu dispositivo"
        className={`h-9 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100/80 text-blue-800 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
          fullWidth ? 'w-full px-3' : compact ? 'px-2.5 sm:px-3' : 'px-3.5'
        }`}
      >
        <Download className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </button>
      {modal}
    </>
  );
}
