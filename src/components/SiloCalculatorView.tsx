import React, { useState } from 'react';
import { Calculator, ExternalLink, RefreshCw, Maximize2, Shield } from 'lucide-react';

interface SiloCalculatorViewProps {
  token: string | null;
}

export function SiloCalculatorView({ token }: SiloCalculatorViewProps) {
  const [reloading, setReloading] = useState(false);
  const targetUrl = 'https://silo-storage-calculator-165707621695.us-east1.run.app';

  function handleReload() {
    setReloading(true);
    setTimeout(() => setReloading(false), 600);
  }

  return (
    <div className="space-y-4 h-[calc(100dvh-7rem)] flex flex-col">
      {/* Header bar */}
      <div className="flex items-center justify-between bg-white dark:bg-slate-900 px-6 py-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400">
            <Calculator className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-slate-900 dark:text-white">Calculadora de Silos y Almacenamiento</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">Aplicación externa integrada en BaseCore PHP</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleReload}
            className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} />
            Recargar
          </button>
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 shadow-sm whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Abrir en pestaña
          </a>
        </div>
      </div>

      {/* Embedded Iframe View */}
      <div className="flex-1 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden relative flex flex-col">
        {!reloading ? (
          <iframe
            src={targetUrl}
            title="Calculadora de Silos"
            className="w-full flex-1 border-0 bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-slate-500 text-sm">
            Recargando aplicación externa...
          </div>
        )}
      </div>
    </div>
  );
}
