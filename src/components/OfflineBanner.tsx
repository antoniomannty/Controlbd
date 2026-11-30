import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineBanner() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
      className="fixed left-4 right-4 sm:left-auto sm:right-6 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-lg shadow-lg border border-slate-700 flex items-center gap-2.5 text-xs font-medium"
    >
      <WifiOff className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
      <span>
        Sin conexión a internet. Las operaciones con el servidor requieren red activa.
      </span>
    </div>
  );
}
