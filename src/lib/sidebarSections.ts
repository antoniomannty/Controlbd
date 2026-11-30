import type { SidebarCustomTitles, SidebarSectionId } from '../types';

export interface SidebarSectionMeta {
  id: SidebarSectionId;
  label: string;
  description: string;
  permissionHint: string;
  isPermitted: (roleSlug: string, permissions: string[]) => boolean;
}

export const SIDEBAR_SECTION_CATALOG: SidebarSectionMeta[] = [
  {
    id: 'overview',
    label: 'Resumen',
    description: 'Panel de resumen general, métricas globales y estado de cuenta.',
    permissionHint: 'Acceso general',
    isPermitted: () => true,
  },
  {
    id: 'dashboard',
    label: 'Dashboard',
    description: 'Gráficos, KPIs y widgets analíticos configurables.',
    permissionHint: 'db.read',
    isPermitted: (_roleSlug, permissions) => permissions.includes('db.read'),
  },
  {
    id: 'database',
    label: 'Base de Datos',
    description: 'Explorador de tablas, edición de registros, consola SQL y respaldos.',
    permissionHint: 'db.read',
    isPermitted: (_roleSlug, permissions) => permissions.includes('db.read'),
  },
  {
    id: 'reports',
    label: 'Reportes Avanzados',
    description: 'Generación, exportación y análisis avanzado de reportes.',
    permissionHint: 'db.read',
    isPermitted: (_roleSlug, permissions) => permissions.includes('db.read'),
  },
  {
    id: 'siloCalculator',
    label: 'Calculadora de Silos',
    description: 'Cálculo de capacidad, cubicaje y almacenamiento en silos.',
    permissionHint: 'Acceso general',
    isPermitted: () => true,
  },
  {
    id: 'claimsCalls',
    label: 'Llamada reclamaciones',
    description: 'Formularios de reclamaciones para enviar por correo o WhatsApp y crear tablas con sus respuestas.',
    permissionHint: 'claims.manage',
    isPermitted: (roleSlug, permissions) =>
      permissions.includes('claims.manage') || roleSlug === 'administrador',
  },
  {
    id: 'users',
    label: 'Usuarios',
    description: 'Directorio de cuentas, enlaces compartidos y conexión phpMyAdmin.',
    permissionHint: 'users.view',
    isPermitted: (_roleSlug, permissions) => permissions.includes('users.view'),
  },
  {
    id: 'registrations',
    label: 'Solicitudes',
    description: 'Aprobación o rechazo de solicitudes pendientes de registro.',
    permissionHint: 'Administrador',
    isPermitted: (roleSlug) => roleSlug === 'administrador',
  },
  {
    id: 'permissions',
    label: 'Permisos y Roles',
    description: 'Matriz de permisos RBAC, políticas de registro y respaldos automáticos.',
    permissionHint: 'roles.manage o users.view',
    isPermitted: (_roleSlug, permissions) =>
      permissions.includes('roles.manage') || permissions.includes('users.view'),
  },
  {
    id: 'audit',
    label: 'Auditoría',
    description: 'Historial detallado de accesos, operaciones y cambios de seguridad.',
    permissionHint: 'audit.view',
    isPermitted: (roleSlug, permissions) =>
      permissions.includes('audit.view') || roleSlug === 'administrador',
  },
  {
    id: 'php',
    label: 'Proyecto PHP',
    description: 'Código fuente PHP PDO listo para exportar y desplegar.',
    permissionHint: 'php.export',
    isPermitted: (_roleSlug, permissions) => permissions.includes('php.export'),
  },
];

export const ALL_SIDEBAR_SECTION_IDS: SidebarSectionId[] = SIDEBAR_SECTION_CATALOG.map(
  (item) => item.id
);

const DEFAULT_LABEL_MAP = new Map<SidebarSectionId, string>(
  SIDEBAR_SECTION_CATALOG.map((item) => [item.id, item.label])
);

export function getSidebarSectionLabel(
  id: SidebarSectionId,
  customTitles?: SidebarCustomTitles | null
): string {
  const custom = customTitles?.[id]?.trim();
  if (custom) return custom;
  return DEFAULT_LABEL_MAP.get(id) ?? id;
}

export function getEligibleSidebarSections(
  roleSlug: string,
  permissions: string[]
): SidebarSectionId[] {
  return SIDEBAR_SECTION_CATALOG.filter((s) => s.isPermitted(roleSlug, permissions)).map(
    (s) => s.id
  );
}
