import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  AlignLeft,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Calculator,
  CircleDot,
  Download,
  Filter,
  Hash,
  Pencil,
  PieChart as PieChartIcon,
  Plus,
  Printer,
  Radar as RadarIcon,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Table2,
  Target,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  AuthUser,
  DashboardWidgetConfig,
  DashboardWidgetSpan,
  DashboardWidgetType,
  EvaluatedDashboardWidget,
  TableMeta,
} from '../types';

interface DashboardViewProps {
  token: string;
  user: AuthUser;
  onNavigateToDatabase: () => void;
}

const AGG_LABELS: Record<string, string> = {
  count: 'Conteo de filas',
  sum: 'Suma',
  avg: 'Promedio',
  min: 'Mínimo',
  max: 'Máximo',
};

const METRIC_LABELS: Record<string, string> = {
  count: 'Cantidad',
  sum: 'Suma',
  avg: 'Promedio',
};

const GRANULARITY_LABELS: Record<string, string> = {
  raw: 'Valor exacto',
  day: 'Por día',
  month: 'Por mes',
};

const CHART_PALETTE = [
  '#1d4ed8', // blue-700
  '#0f766e', // teal-700
  '#b45309', // amber-700
  '#4338ca', // indigo-700
  '#be123c', // rose-700
  '#0369a1', // sky-700
  '#15803d', // green-700
  '#7e22ce', // purple-700
  '#334155', // slate-700
  '#c2410c', // orange-700
  '#0e7490', // cyan-700
  '#4d7c0f', // lime-700
];

function formatNumeric(val: number): string {
  return new Intl.NumberFormat('es-ES', {
    maximumFractionDigits: 2,
  }).format(val);
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, rows: Array<Array<unknown>>) {
  const csvBody = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${csvBody}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function slugifyFilename(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'reporte';
}

export function DashboardView({ token, user, onNavigateToDatabase }: DashboardViewProps) {
  const canRead = user.permissions.includes('db.read');

  const [widgets, setWidgets] = useState<EvaluatedDashboardWidget[]>([]);
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [editMode, setEditMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modal Añadir / Editar widget
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formType, setFormType] = useState<DashboardWidgetType>('kpi');
  const [formTable, setFormTable] = useState('');
  const [formSpan, setFormSpan] = useState<DashboardWidgetSpan>(2);

  // Configuración KPI / Meta / Resumen
  const [kpiAgg, setKpiAgg] = useState<'count' | 'sum' | 'avg' | 'min' | 'max'>('count');
  const [kpiCol, setKpiCol] = useState('');
  const [kpiPrefix, setKpiPrefix] = useState('');
  const [kpiSuffix, setKpiSuffix] = useState('');
  const [gaugeTarget, setGaugeTarget] = useState('100');

  // Configuración Bar / HBar / Pie / Line / Radar
  const [barGroupBy, setBarGroupBy] = useState('');
  const [barMetric, setBarMetric] = useState<'count' | 'sum' | 'avg'>('count');
  const [barValueCol, setBarValueCol] = useState('');
  const [chartLimit, setChartLimit] = useState(8);
  const [lineGranularity, setLineGranularity] = useState<'raw' | 'day' | 'month'>('day');
  const [chartVariant, setChartVariant] = useState<'donut' | 'pie' | 'area' | 'line'>('donut');

  // Configuración Scatter (X vs Y)
  const [scatterXCol, setScatterXCol] = useState('');
  const [scatterYCol, setScatterYCol] = useState('');
  const [scatterLabelCol, setScatterLabelCol] = useState('');
  const [scatterLimit, setScatterLimit] = useState(50);

  // Configuración Table
  const [tableCols, setTableCols] = useState<string[]>([]);
  const [tableSortBy, setTableSortBy] = useState('id');
  const [tableSortDir, setTableSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [tableLimit, setTableLimit] = useState(5);

  const [savingWidget, setSavingWidget] = useState(false);

  // Filtros dinámicos conectados a los datos reales de las tablas
  const [activeFilters, setActiveFilters] = useState<
    Array<{ table: string; column: string; value: string }>
  >([]);
  const [filterDraftTable, setFilterDraftTable] = useState('');
  const [filterDraftColumn, setFilterDraftColumn] = useState('');
  const [filterDraftValue, setFilterDraftValue] = useState('');
  const [distinctCache, setDistinctCache] = useState<Record<string, Record<string, string[]>>>({});

  const loadDistinctForTable = useCallback(
    async (tableName: string) => {
      if (!tableName || !canRead) return;
      try {
        const data = await apiRequest<{ table: string; valuesByColumn: Record<string, string[]> }>(
          `/api/db/tables/${encodeURIComponent(tableName)}/distinct`,
          { token }
        );
        setDistinctCache((prev) => ({
          ...prev,
          [tableName]: data.valuesByColumn ?? {},
        }));
      } catch {
        // Ignore transient lookup errors
      }
    },
    [token, canRead]
  );

  const loadDashboard = useCallback(async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (activeFilters.length > 0) {
        params.set('filters', JSON.stringify(activeFilters));
      }
      const queryString = params.toString();
      const data = await apiRequest<{
        widgets: EvaluatedDashboardWidget[];
        tables: TableMeta[];
      }>(`/api/dashboard/widgets${queryString ? `?${queryString}` : ''}`, { token });
      setWidgets(data.widgets);
      setTables(data.tables);
      setFilterDraftTable((prev) =>
        prev && data.tables.some((t) => t.name === prev) ? prev : data.tables[0]?.name ?? ''
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el dashboard.');
    } finally {
      setLoading(false);
    }
  }, [token, canRead, activeFilters]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (filterDraftTable && canRead) {
      loadDistinctForTable(filterDraftTable);
    }
  }, [filterDraftTable, canRead, loadDistinctForTable]);

  function toggleQuickFilter(tableName: string, column: string | undefined, rawValue: string) {
    if (!column || !rawValue || rawValue === 'Sin definir') return;
    setActiveFilters((prev) => {
      const existing = prev.find((f) => f.table === tableName && f.column === column);
      if (existing && existing.value === rawValue) {
        return prev.filter((f) => !(f.table === tableName && f.column === column));
      }
      const withoutSame = prev.filter((f) => !(f.table === tableName && f.column === column));
      return [...withoutSame, { table: tableName, column, value: rawValue }];
    });
    if (filterDraftTable === tableName && filterDraftColumn === column) {
      setFilterDraftValue((prev) => (prev === rawValue ? '' : rawValue));
    }
  }

  function applyTableDefaults(tableName: string, type: DashboardWidgetType) {
    const meta = tables.find((t) => t.name === tableName);
    if (!meta) return;
    const nonPkCols = meta.columns.filter((c) => !c.pk);
    const numericCols = nonPkCols.filter(
      (c) =>
        c.type.toUpperCase().includes('INT') ||
        c.type.toUpperCase().includes('REAL') ||
        c.type.toUpperCase().includes('FLOAT') ||
        c.type.toUpperCase().includes('DOUBLE')
    );
    const textCols = nonPkCols.filter((c) => c.type.toUpperCase().includes('TEXT'));
    const dateLikeCol = nonPkCols.find((c) =>
      /(fecha|date|created|updated|mes|month|year|anio)/i.test(c.name)
    );

    setKpiCol(numericCols[0]?.name ?? nonPkCols[0]?.name ?? '');
    if (type === 'line') {
      setBarGroupBy(dateLikeCol?.name ?? textCols[0]?.name ?? nonPkCols[0]?.name ?? 'id');
      setChartLimit(24);
      setLineGranularity(dateLikeCol ? 'day' : 'raw');
      setChartVariant('area');
    } else if (type === 'pie') {
      setBarGroupBy(textCols[0]?.name ?? nonPkCols[0]?.name ?? 'id');
      setChartLimit(8);
      setChartVariant('donut');
    } else {
      setBarGroupBy(textCols[0]?.name ?? nonPkCols[0]?.name ?? 'id');
      setChartLimit(8);
    }
    setBarValueCol(numericCols[0]?.name ?? nonPkCols[0]?.name ?? '');
    setScatterXCol(numericCols[0]?.name ?? nonPkCols[0]?.name ?? '');
    setScatterYCol(numericCols[1]?.name ?? numericCols[0]?.name ?? nonPkCols[1]?.name ?? nonPkCols[0]?.name ?? '');
    setScatterLabelCol(textCols[0]?.name ?? '');
    setScatterLimit(50);
    setTableCols(meta.columns.slice(0, 5).map((c) => c.name));
    setTableSortBy(meta.columns.find((c) => c.pk)?.name ?? meta.columns[0]?.name ?? 'id');

    if (modalMode === 'create') {
      if (type === 'kpi') {
        setFormTitle(`Total en ${tableName}`);
      } else if (type === 'gauge') {
        setFormTitle(`Meta de ${tableName}`);
      } else if (type === 'summary') {
        setFormTitle(`Resumen estadístico de ${tableName}`);
      } else if (type === 'bar') {
        setFormTitle(`Distribución de ${tableName}`);
      } else if (type === 'hbar') {
        setFormTitle(`Ranking de ${tableName}`);
      } else if (type === 'pie') {
        setFormTitle(`Proporción de ${tableName}`);
      } else if (type === 'line') {
        setFormTitle(`Tendencia en ${tableName}`);
      } else if (type === 'radar') {
        setFormTitle(`Comparativa radar de ${tableName}`);
      } else if (type === 'scatter') {
        setFormTitle(`Dispersión en ${tableName}`);
      } else {
        setFormTitle(`Registros recientes de ${tableName}`);
      }
    }
  }

  function openCreateModal() {
    const defaultTable = tables[0]?.name ?? '';
    setEditingId(null);
    setModalMode('create');
    setFormType('kpi');
    setFormTable(defaultTable);
    setFormSpan(2);
    setKpiAgg('count');
    setKpiPrefix('');
    setKpiSuffix('');
    setGaugeTarget('100');
    setBarMetric('count');
    setChartLimit(8);
    setLineGranularity('day');
    setChartVariant('donut');
    setScatterLimit(50);
    setTableSortDir('DESC');
    setTableLimit(5);
    setFormTitle(defaultTable ? `Total en ${defaultTable}` : 'Nuevo indicador');

    const meta = tables.find((t) => t.name === defaultTable);
    if (meta) {
      const nonPk = meta.columns.filter((c) => !c.pk);
      const numeric = nonPk.filter(
        (c) => c.type.toUpperCase().includes('INT') || c.type.toUpperCase().includes('REAL')
      );
      const text = nonPk.filter((c) => c.type.toUpperCase().includes('TEXT'));
      setKpiCol(numeric[0]?.name ?? nonPk[0]?.name ?? '');
      setBarGroupBy(nonPk[0]?.name ?? 'id');
      setBarValueCol(numeric[0]?.name ?? nonPk[0]?.name ?? '');
      setScatterXCol(numeric[0]?.name ?? nonPk[0]?.name ?? '');
      setScatterYCol(numeric[1]?.name ?? numeric[0]?.name ?? nonPk[1]?.name ?? nonPk[0]?.name ?? '');
      setScatterLabelCol(text[0]?.name ?? '');
      setTableCols(meta.columns.slice(0, 5).map((c) => c.name));
      setTableSortBy(meta.columns.find((c) => c.pk)?.name ?? meta.columns[0]?.name ?? 'id');
    }
    setError(null);
  }

  function openEditModal(w: EvaluatedDashboardWidget) {
    setEditingId(w.id);
    setModalMode('edit');
    setFormTitle(w.title);
    setFormType(w.widgetType);
    setFormTable(w.tableName);
    setFormSpan(w.span);

    const meta = tables.find((t) => t.name === w.tableName) ?? tables[0];
    const nonPk = meta?.columns.filter((c) => !c.pk) ?? [];
    const numeric = nonPk.filter(
      (c) => c.type.toUpperCase().includes('INT') || c.type.toUpperCase().includes('REAL')
    );
    const text = nonPk.filter((c) => c.type.toUpperCase().includes('TEXT'));

    setKpiAgg(w.config.aggregation ?? 'count');
    setKpiCol(w.config.column ?? numeric[0]?.name ?? nonPk[0]?.name ?? '');
    setKpiPrefix(w.config.prefix ?? '');
    setKpiSuffix(w.config.suffix ?? '');
    setGaugeTarget(String(w.config.target ?? 100));

    setBarGroupBy(w.config.groupBy ?? nonPk[0]?.name ?? 'id');
    setBarMetric(w.config.metric ?? 'count');
    setBarValueCol(w.config.valueColumn ?? numeric[0]?.name ?? nonPk[0]?.name ?? '');
    setChartLimit(w.config.limit ?? (w.widgetType === 'line' ? 24 : 8));
    setLineGranularity(w.config.dateGranularity ?? 'raw');
    setChartVariant(
      w.config.chartVariant ?? (w.widgetType === 'line' ? 'area' : 'donut')
    );

    setScatterXCol(w.config.xColumn ?? numeric[0]?.name ?? nonPk[0]?.name ?? '');
    setScatterYCol(
      w.config.yColumn ?? numeric[1]?.name ?? numeric[0]?.name ?? nonPk[1]?.name ?? nonPk[0]?.name ?? ''
    );
    setScatterLabelCol(w.config.labelColumn ?? text[0]?.name ?? '');
    setScatterLimit(w.config.limit ?? 50);

    setTableCols(
      w.config.columns && w.config.columns.length > 0
        ? w.config.columns
        : meta?.columns.slice(0, 5).map((c) => c.name) ?? []
    );
    setTableSortBy(w.config.sortBy ?? meta?.columns.find((c) => c.pk)?.name ?? 'id');
    setTableSortDir(w.config.sortDir ?? 'DESC');
    setTableLimit(w.config.limit ?? 5);
    setError(null);
  }

  async function handleSaveWidget(e: React.FormEvent) {
    e.preventDefault();
    setSavingWidget(true);
    setError(null);
    setNotice(null);

    let config: DashboardWidgetConfig = {};
    if (formType === 'kpi' || formType === 'gauge') {
      const parsedTarget = Number(gaugeTarget);
      config = {
        aggregation: kpiAgg,
        column: kpiAgg === 'count' ? undefined : kpiCol,
        prefix: kpiPrefix,
        suffix: kpiSuffix,
        ...(formType === 'gauge'
          ? { target: Number.isFinite(parsedTarget) && parsedTarget > 0 ? parsedTarget : 100 }
          : {}),
      };
    } else if (formType === 'summary') {
      config = {
        column: kpiCol,
        prefix: kpiPrefix,
        suffix: kpiSuffix,
      };
    } else if (
      formType === 'bar' ||
      formType === 'hbar' ||
      formType === 'pie' ||
      formType === 'line' ||
      formType === 'radar'
    ) {
      config = {
        groupBy: barGroupBy,
        metric: barMetric,
        valueColumn: barMetric === 'count' ? undefined : barValueCol,
        limit: chartLimit,
        ...(formType === 'line' ? { dateGranularity: lineGranularity } : {}),
        ...(formType === 'pie'
          ? { chartVariant: chartVariant === 'pie' ? 'pie' : 'donut' }
          : formType === 'line'
            ? { chartVariant: chartVariant === 'line' ? 'line' : 'area' }
            : {}),
      };
    } else if (formType === 'scatter') {
      config = {
        xColumn: scatterXCol,
        yColumn: scatterYCol,
        labelColumn: scatterLabelCol || undefined,
        limit: scatterLimit,
      };
    } else {
      config = {
        columns: tableCols,
        sortBy: tableSortBy,
        sortDir: tableSortDir,
        limit: tableLimit,
      };
    }

    try {
      if (modalMode === 'create') {
        await apiRequest('/api/dashboard/widgets', {
          method: 'POST',
          token,
          body: {
            title: formTitle.trim(),
            widgetType: formType,
            tableName: formTable,
            span: formSpan,
            config,
          },
        });
        setNotice(`Widget "${formTitle.trim()}" añadido al dashboard.`);
      } else if (modalMode === 'edit' && editingId !== null) {
        await apiRequest(`/api/dashboard/widgets/${editingId}`, {
          method: 'PUT',
          token,
          body: {
            title: formTitle.trim(),
            widgetType: formType,
            tableName: formTable,
            span: formSpan,
            config,
          },
        });
        setNotice(`Widget "${formTitle.trim()}" actualizado.`);
      }
      setModalMode(null);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el widget.');
    } finally {
      setSavingWidget(false);
    }
  }

  async function handleChangeSpan(
    widget: EvaluatedDashboardWidget,
    nextSpan: DashboardWidgetSpan
  ) {
    try {
      await apiRequest(`/api/dashboard/widgets/${widget.id}`, {
        method: 'PUT',
        token,
        body: { span: nextSpan },
      });
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el tamaño.');
    }
  }

  async function handleMoveWidget(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= widgets.length) return;
    const reordered = [...widgets];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    setWidgets(reordered);

    try {
      await apiRequest('/api/dashboard/widgets/reorder', {
        method: 'PATCH',
        token,
        body: { orderedIds: reordered.map((w) => w.id) },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el orden.');
      await loadDashboard();
    }
  }

  async function handleDeleteWidget(id: number) {
    try {
      await apiRequest(`/api/dashboard/widgets/${id}`, { method: 'DELETE', token });
      setWidgets((prev) => prev.filter((w) => w.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el widget.');
    }
  }

  async function handleResetDefaults() {
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/dashboard/widgets/reset', { method: 'POST', token });
      setNotice('Dashboard restablecido con base en las tablas actuales.');
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo restablecer el dashboard.');
    }
  }

  function handleExportWidgetCsv(w: EvaluatedDashboardWidget) {
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `${slugifyFilename(w.title)}-${dateStamp}.csv`;

    if (
      w.widgetType === 'bar' ||
      w.widgetType === 'hbar' ||
      w.widgetType === 'pie' ||
      w.widgetType === 'radar'
    ) {
      const bars = w.data?.bars ?? [];
      const total = w.data?.total ?? bars.reduce((acc, b) => acc + Math.max(0, b.value), 0);
      const rows: Array<Array<unknown>> = [
        [w.config.groupBy ?? 'Categoría', METRIC_LABELS[w.config.metric ?? 'count'] ?? 'Valor', 'Porcentaje (%)'],
        ...bars.map((b) => [
          b.label,
          b.value,
          total > 0 ? ((Math.max(0, b.value) / total) * 100).toFixed(2) : '0.00',
        ]),
      ];
      downloadCsvFile(filename, rows);
      return;
    }

    if (w.widgetType === 'line') {
      const series = w.data?.series ?? [];
      const rows: Array<Array<unknown>> = [
        [w.config.groupBy ?? 'Periodo', METRIC_LABELS[w.config.metric ?? 'count'] ?? 'Valor'],
        ...series.map((pt) => [pt.label, pt.value]),
      ];
      downloadCsvFile(filename, rows);
      return;
    }

    if (w.widgetType === 'scatter') {
      const points = w.data?.points ?? [];
      const rows: Array<Array<unknown>> = [
        [w.config.labelColumn ?? 'Etiqueta', w.config.xColumn ?? 'Eje X', w.config.yColumn ?? 'Eje Y'],
        ...points.map((pt) => [pt.label, pt.x, pt.y]),
      ];
      downloadCsvFile(filename, rows);
      return;
    }

    if (w.widgetType === 'summary' && w.data?.summary) {
      const s = w.data.summary;
      const rows: Array<Array<unknown>> = [
        ['Columna', 'Conteo', 'Suma', 'Promedio', 'Mínimo', 'Máximo'],
        [w.config.column ?? '', s.count, s.sum, s.avg, s.min, s.max],
      ];
      downloadCsvFile(filename, rows);
      return;
    }

    if (w.widgetType === 'table') {
      const cols = w.data?.columns ?? [];
      const dataRows = w.data?.rows ?? [];
      const rows: Array<Array<unknown>> = [
        cols,
        ...dataRows.map((r) => cols.map((col) => (r[col] === null || r[col] === undefined ? '' : r[col]))),
      ];
      downloadCsvFile(filename, rows);
    }
  }

  function handleExportFullReportCsv() {
    const now = new Date();
    const dateStamp = now.toISOString().slice(0, 10);
    const rows: Array<Array<unknown>> = [
      ['Reporte Analítico - BaseCore PHP'],
      ['Generado', now.toLocaleString('es-ES')],
      ['Usuario', user.fullName],
      [
        'Filtros activos',
        activeFilters.length > 0
          ? activeFilters.map((f) => `${f.table}.${f.column} = ${f.value}`).join(' | ')
          : 'Ninguno',
      ],
      [],
    ];

    const kpiWidgets = widgets.filter(
      (w) => w.status === 'ok' && (w.widgetType === 'kpi' || w.widgetType === 'gauge')
    );
    if (kpiWidgets.length > 0) {
      rows.push(['Indicadores KPI y Metas']);
      rows.push(['Título', 'Tabla', 'Operación', 'Valor', 'Meta', 'Cumplimiento (%)', 'Total sin filtro', 'Filas evaluadas']);
      for (const w of kpiWidgets) {
        const formattedVal = `${w.config.prefix ?? ''}${w.data?.value ?? 0}${w.config.suffix ?? ''}`;
        const formattedUnfiltered =
          w.data?.unfilteredValue !== undefined
            ? `${w.config.prefix ?? ''}${w.data.unfilteredValue}${w.config.suffix ?? ''}`
            : '';
        rows.push([
          w.title,
          w.tableName,
          AGG_LABELS[w.config.aggregation ?? 'count'] ?? 'Conteo',
          formattedVal,
          w.widgetType === 'gauge' ? `${w.config.prefix ?? ''}${w.data?.target ?? 100}${w.config.suffix ?? ''}` : '',
          w.widgetType === 'gauge' ? `${w.data?.progressPct ?? 0}%` : '',
          formattedUnfiltered,
          w.data?.rowCount ?? 0,
        ]);
      }
      rows.push([]);
    }

    for (const w of widgets) {
      if (w.status !== 'ok' || w.widgetType === 'kpi' || w.widgetType === 'gauge') continue;

      if (w.widgetType === 'summary' && w.data?.summary) {
        const s = w.data.summary;
        rows.push([`${w.title} (${w.tableName} · ${w.config.column ?? ''})`]);
        rows.push(['Conteo', 'Suma', 'Promedio', 'Mínimo', 'Máximo']);
        rows.push([s.count, s.sum, s.avg, s.min, s.max]);
        rows.push([]);
      } else if (
        w.widgetType === 'bar' ||
        w.widgetType === 'hbar' ||
        w.widgetType === 'pie' ||
        w.widgetType === 'radar'
      ) {
        const bars = w.data?.bars ?? [];
        const total = w.data?.total ?? bars.reduce((acc, b) => acc + Math.max(0, b.value), 0);
        rows.push([`${w.title} (${w.tableName})`]);
        rows.push([
          w.config.groupBy ?? 'Categoría',
          METRIC_LABELS[w.config.metric ?? 'count'] ?? 'Valor',
          'Porcentaje (%)',
        ]);
        for (const b of bars) {
          rows.push([
            b.label,
            b.value,
            total > 0 ? ((Math.max(0, b.value) / total) * 100).toFixed(2) : '0.00',
          ]);
        }
        rows.push([]);
      } else if (w.widgetType === 'line') {
        const series = w.data?.series ?? [];
        rows.push([`${w.title} (${w.tableName})`]);
        rows.push([w.config.groupBy ?? 'Periodo', METRIC_LABELS[w.config.metric ?? 'count'] ?? 'Valor']);
        for (const pt of series) {
          rows.push([pt.label, pt.value]);
        }
        rows.push([]);
      } else if (w.widgetType === 'scatter') {
        const points = w.data?.points ?? [];
        rows.push([`${w.title} (${w.tableName})`]);
        rows.push([w.config.labelColumn ?? 'Etiqueta', w.config.xColumn ?? 'Eje X', w.config.yColumn ?? 'Eje Y']);
        for (const pt of points) {
          rows.push([pt.label, pt.x, pt.y]);
        }
        rows.push([]);
      } else if (w.widgetType === 'table') {
        const cols = w.data?.columns ?? [];
        const dataRows = w.data?.rows ?? [];
        rows.push([
          `${w.title} (${w.tableName} - mostrando ${dataRows.length} de ${w.data?.totalRowCount ?? dataRows.length})`,
        ]);
        rows.push(cols);
        for (const r of dataRows) {
          rows.push(cols.map((col) => (r[col] === null || r[col] === undefined ? '' : r[col])));
        }
        rows.push([]);
      }
    }

    downloadCsvFile(`reporte-dashboard-${dateStamp}.csv`, rows);
    setNotice('Reporte consolidado exportado en formato CSV.');
  }

  if (!canRead) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido al Dashboard</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({user.roleName}) no incluye el permiso{' '}
          <span className="font-mono">db.read</span>.
        </p>
      </div>
    );
  }

  const selectedTableMeta = tables.find((t) => t.name === formTable) ?? null;

  return (
    <div className="space-y-6">
      {/* Encabezado exclusivo para impresión */}
      <div className="hidden print:block border-b border-slate-300 pb-4">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-950">Reporte analítico · BaseCore PHP</h1>
            <p className="text-xs text-slate-600 mt-1">
              Generado por {user.fullName} · {new Date().toLocaleString('es-ES')}
            </p>
          </div>
          <div className="text-right text-xs text-slate-600 tabular-nums">
            <div>{widgets.length} widget(s) incluidos</div>
          </div>
        </div>
        {activeFilters.length > 0 && (
          <div className="mt-2.5 text-xs text-slate-700">
            <span className="font-semibold">Filtros aplicados:</span>{' '}
            {activeFilters.map((f) => `${f.table}.${f.column} = ${f.value}`).join(' · ')}
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="print:hidden flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="print:hidden flex items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Barra superior del Dashboard */}
      <div className="print:hidden bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-950">
            Panel analítico y reportes
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="tabular-nums">{widgets.length} widget(s) activos</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{tables.length} tabla(s) disponibles</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={handleExportFullReportCsv}
            title="Descargar reporte consolidado en CSV"
            className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            title="Imprimir o guardar reporte en PDF"
            className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimir / PDF</span>
          </button>

          <button
            type="button"
            onClick={() => setEditMode((prev) => !prev)}
            className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              editMode
                ? 'bg-slate-900 border-slate-900 text-white'
                : 'border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{editMode ? 'Listo' : 'Personalizar'}</span>
          </button>

          <button
            type="button"
            onClick={handleResetDefaults}
            title="Generar widgets iniciales según las tablas actuales"
            className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restablecer</span>
          </button>

          <button
            type="button"
            onClick={() => {
              loadDashboard();
              if (filterDraftTable) loadDistinctForTable(filterDraftTable);
            }}
            className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>

          <button
            type="button"
            disabled={tables.length === 0}
            onClick={openCreateModal}
            className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Añadir widget</span>
          </button>
        </div>
      </div>

      {/* Filtro desplegable dinámico conectado a las tablas de la base de datos */}
      {tables.length > 0 && (
        <div className="print:hidden bg-white border border-slate-200 rounded-xl px-5 py-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mr-1">
              <Filter className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              <span>Filtro por datos:</span>
            </div>

            <select
              aria-label="Tabla a filtrar en el dashboard"
              value={filterDraftTable}
              onChange={(e) => {
                setFilterDraftTable(e.target.value);
                setFilterDraftColumn('');
                setFilterDraftValue('');
              }}
              className="h-8 px-2.5 w-full sm:w-auto rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>

            {(() => {
              const draftTableMeta = tables.find((t) => t.name === filterDraftTable);
              const tableDistinct = distinctCache[filterDraftTable] ?? {};
              const availableValues = filterDraftColumn
                ? tableDistinct[filterDraftColumn] ?? []
                : [];

              return (
                <>
                  <select
                    aria-label="Columna a filtrar en el dashboard"
                    value={filterDraftColumn}
                    disabled={!draftTableMeta}
                    onChange={(e) => {
                      const nextCol = e.target.value;
                      setFilterDraftColumn(nextCol);
                      const existing = activeFilters.find(
                        (f) => f.table === filterDraftTable && f.column === nextCol
                      );
                      setFilterDraftValue(existing?.value ?? '');
                    }}
                    className="h-8 px-2.5 w-full sm:w-auto rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="">Seleccionar columna...</option>
                    {(draftTableMeta?.columns ?? []).map((col) => {
                      const count = tableDistinct[col.name]?.length ?? 0;
                      return (
                        <option key={col.name} value={col.name}>
                          {col.name} ({count})
                        </option>
                      );
                    })}
                  </select>

                  <select
                    aria-label="Valor almacenado en base de datos"
                    value={filterDraftValue}
                    disabled={!filterDraftColumn || availableValues.length === 0}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setFilterDraftValue(nextVal);
                      if (!filterDraftTable || !filterDraftColumn) return;
                      setActiveFilters((prev) => {
                        const withoutSame = prev.filter(
                          (f) => !(f.table === filterDraftTable && f.column === filterDraftColumn)
                        );
                        if (!nextVal) return withoutSame;
                        return [
                          ...withoutSame,
                          { table: filterDraftTable, column: filterDraftColumn, value: nextVal },
                        ];
                      });
                    }}
                    className="h-8 px-2.5 w-full sm:w-auto sm:min-w-[190px] sm:max-w-[300px] rounded-lg border border-slate-300 bg-white text-xs text-slate-900 disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="">
                      {!filterDraftColumn
                        ? 'Elige una columna primero'
                        : availableValues.length === 0
                          ? 'Sin datos registrados'
                          : 'Todos los valores'}
                    </option>
                    {availableValues.map((val) => (
                      <option key={val} value={val}>
                        {val}
                      </option>
                    ))}
                  </select>
                </>
              );
            })()}

            {activeFilters.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveFilters([]);
                  setFilterDraftValue('');
                }}
                className="h-8 px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Quitar filtros</span>
              </button>
            )}
          </div>

          {activeFilters.length > 0 && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-slate-500 uppercase tracking-wide mr-1">
                Activos:
              </span>
              {activeFilters.map((f) => (
                <div
                  key={`${f.table}.${f.column}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-xs text-blue-900"
                >
                  <span className="font-mono text-[11px] text-blue-800">
                    {f.table}.{f.column}
                  </span>
                  <span className="text-blue-400">=</span>
                  <span className="font-medium max-w-[180px] truncate">{f.value}</span>
                  <button
                    type="button"
                    aria-label={`Quitar filtro ${f.table}.${f.column}`}
                    onClick={() => {
                      setActiveFilters((prev) =>
                        prev.filter((item) => !(item.table === f.table && item.column === f.column))
                      );
                      if (f.table === filterDraftTable && f.column === filterDraftColumn) {
                        setFilterDraftValue('');
                      }
                    }}
                    className="ml-0.5 text-blue-700 hover:text-blue-950 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Grid de widgets */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-6">
          <div className="xl:col-span-2 h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="xl:col-span-2 h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="xl:col-span-2 h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
        </div>
      ) : tables.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-base font-semibold text-slate-900">
            No hay tablas creadas para visualizar
          </p>
          <p className="mt-1.5 text-sm text-slate-600">
            Inserta al menos una tabla en la base de datos para crear indicadores, gráficos y vistas
            rápidas.
          </p>
          <button
            type="button"
            onClick={onNavigateToDatabase}
            className="mt-5 h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer"
          >
            Ir a Base de Datos
          </button>
        </div>
      ) : widgets.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-base font-semibold text-slate-900">Tu dashboard está vacío</p>
          <p className="mt-1.5 text-sm text-slate-600">
            Añade indicadores KPI, gráficos de barras, circulares, tendencias o tablas rápidas
            conectadas a tus tablas.
          </p>
          <div className="mt-5 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={openCreateModal}
              className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Añadir primer widget</span>
            </button>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
            >
              Cargar plantilla automática
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-6 items-stretch">
          {widgets.map((w, idx) => {
            const spanClass =
              w.span === 6
                ? 'md:col-span-2 xl:col-span-6'
                : w.span === 5
                  ? 'md:col-span-2 xl:col-span-5'
                  : w.span === 4
                    ? 'md:col-span-2 xl:col-span-4'
                    : w.span === 3
                      ? 'md:col-span-2 xl:col-span-3'
                      : w.span === 2
                        ? 'col-span-1 md:col-span-1 xl:col-span-2'
                        : 'col-span-1';

            const activeGroupFilter = activeFilters.find(
              (f) => f.table === w.tableName && f.column === w.config.groupBy
            );

            const subtitleText =
              w.widgetType === 'kpi'
                ? AGG_LABELS[w.config.aggregation ?? 'count'] ?? 'Indicador'
                : w.widgetType === 'gauge'
                  ? `Meta · ${AGG_LABELS[w.config.aggregation ?? 'count'] ?? 'Indicador'}`
                  : w.widgetType === 'summary'
                    ? `Resumen · ${w.config.column ?? 'columna'}`
                    : w.widgetType === 'bar'
                      ? `Barras · Por ${w.config.groupBy ?? 'campo'}`
                      : w.widgetType === 'hbar'
                        ? `Ranking horizontal · Por ${w.config.groupBy ?? 'campo'}`
                        : w.widgetType === 'pie'
                          ? `${w.config.chartVariant === 'pie' ? 'Pastel' : 'Dona'} · Por ${w.config.groupBy ?? 'campo'}`
                          : w.widgetType === 'line'
                            ? `${w.config.chartVariant === 'line' ? 'Línea' : 'Área'} · ${w.config.groupBy ?? 'campo'} (${
                                GRANULARITY_LABELS[w.config.dateGranularity ?? 'raw'] ?? 'Exacto'
                              })`
                            : w.widgetType === 'radar'
                              ? `Radar · Por ${w.config.groupBy ?? 'campo'}`
                              : w.widgetType === 'scatter'
                                ? `Dispersión · ${w.config.xColumn ?? 'X'} vs ${w.config.yColumn ?? 'Y'}`
                                : `Top ${w.config.limit ?? 5} filas`;

            return (
              <section
                key={w.id}
                className={`${spanClass} report-avoid-break bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col justify-between`}
              >
                <div>
                  <div className="px-5 py-3.5 border-b border-slate-100 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-slate-950 truncate">{w.title}</h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span className="font-mono text-slate-600">{w.tableName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{subtitleText}</span>
                        {activeFilters.some((f) => f.table === w.tableName) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">Filtrado</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="print:hidden flex items-center gap-1 shrink-0">
                      {!editMode &&
                        w.status === 'ok' &&
                        w.widgetType !== 'kpi' &&
                        w.widgetType !== 'gauge' && (
                          <button
                            type="button"
                            onClick={() => handleExportWidgetCsv(w)}
                            title={`Exportar datos de "${w.title}" a CSV`}
                            aria-label={`Exportar ${w.title} a CSV`}
                            className="h-7 px-2 rounded-md border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>CSV</span>
                          </button>
                        )}

                      {editMode && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveWidget(idx, -1)}
                            title="Mover antes"
                            aria-label="Mover antes"
                            className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === widgets.length - 1}
                            onClick={() => handleMoveWidget(idx, 1)}
                            title="Mover después"
                            aria-label="Mover después"
                            className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                          <select
                            aria-label="Ancho del widget"
                            value={w.span}
                            onChange={(e) =>
                              handleChangeSpan(
                                w,
                                Number(e.target.value) as DashboardWidgetSpan
                              )
                            }
                            className="h-7 px-1.5 rounded border border-slate-300 bg-white text-[11px] font-medium text-slate-700"
                          >
                            <option value={1}>1 col</option>
                            <option value={2}>2 cols</option>
                            <option value={3}>3 cols</option>
                            <option value={4}>4 cols</option>
                            <option value={5}>5 cols</option>
                            <option value={6}>6 cols</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => openEditModal(w)}
                            title="Configurar widget"
                            aria-label="Configurar widget"
                            className="p-1 rounded text-slate-500 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteWidget(w.id)}
                            title="Quitar widget"
                            aria-label="Quitar widget"
                            className="p-1 rounded text-slate-500 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Contenido según tipo */}
                  {w.status !== 'ok' ? (
                    <div className="p-5 text-xs text-amber-800 bg-amber-50/60">
                      <p className="font-medium">{w.errorMessage}</p>
                      <div className="mt-3 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => openEditModal(w)}
                          className="text-blue-700 font-medium hover:underline cursor-pointer"
                        >
                          Reconfigurar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteWidget(w.id)}
                          className="text-red-700 font-medium hover:underline cursor-pointer"
                        >
                          Eliminar
                        </button>
                      </div>
                    </div>
                  ) : w.widgetType === 'kpi' ? (
                    <div className="p-5">
                      <div className="text-3xl font-bold tracking-tight text-slate-950 tabular-nums">
                        {w.config.prefix ?? ''}
                        {formatNumeric(w.data?.value ?? 0)}
                        {w.config.suffix ?? ''}
                      </div>
                      <div className="mt-2 text-xs text-slate-500 tabular-nums space-y-1">
                        <div>
                          {w.config.aggregation && w.config.aggregation !== 'count'
                            ? `Columna ${w.config.column} · ${w.data?.rowCount ?? 0} fila(s) evaluadas`
                            : `Conteo directo en ${w.tableName}`}
                        </div>
                        {w.data?.unfilteredValue !== undefined && (
                          <div className="text-blue-700 font-medium">
                            De {w.config.prefix ?? ''}
                            {formatNumeric(w.data.unfilteredValue)}
                            {w.config.suffix ?? ''} totales (
                            {w.data.unfilteredValue > 0
                              ? (((w.data.value ?? 0) / w.data.unfilteredValue) * 100).toFixed(1)
                              : '0.0'}
                            %)
                          </div>
                        )}
                      </div>
                    </div>
                  ) : w.widgetType === 'gauge' ? (
                    (() => {
                      const val = w.data?.value ?? 0;
                      const target = w.data?.target ?? 100;
                      const pct = w.data?.progressPct ?? 0;
                      const clampedPct = Math.max(0, Math.min(100, pct));
                      const gaugeColor =
                        pct >= 100 ? '#15803d' : pct >= 60 ? '#1d4ed8' : '#b45309';
                      const gaugeData = [
                        { name: 'Progreso', value: clampedPct },
                        { name: 'Restante', value: Math.max(0, 100 - clampedPct) },
                      ];
                      return (
                        <div className="p-5 space-y-3">
                          <div className="relative h-[132px] w-full">
                            <ResponsiveContainer width="100%" height={132}>
                              <PieChart>
                                <Pie
                                  data={gaugeData}
                                  dataKey="value"
                                  cx="50%"
                                  cy="82%"
                                  startAngle={180}
                                  endAngle={0}
                                  innerRadius={56}
                                  outerRadius={80}
                                  paddingAngle={0}
                                  isAnimationActive={false}
                                  stroke="none"
                                >
                                  <Cell fill={gaugeColor} />
                                  <Cell fill="#e2e8f0" />
                                </Pie>
                              </PieChart>
                            </ResponsiveContainer>
                            <div className="absolute inset-x-0 bottom-2 text-center pointer-events-none">
                              <div className="text-2xl font-bold text-slate-950 tabular-nums">
                                {pct.toFixed(1)}%
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums">
                                {w.config.prefix ?? ''}
                                {formatNumeric(val)}
                                {w.config.suffix ?? ''} / {w.config.prefix ?? ''}
                                {formatNumeric(target)}
                                {w.config.suffix ?? ''}
                              </div>
                            </div>
                          </div>
                          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                            <span>
                              {val >= target
                                ? `Meta superada (+${w.config.prefix ?? ''}${formatNumeric(
                                    Number((val - target).toFixed(2))
                                  )}${w.config.suffix ?? ''})`
                                : `Faltan ${w.config.prefix ?? ''}${formatNumeric(
                                    Number((target - val).toFixed(2))
                                  )}${w.config.suffix ?? ''}`}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              {w.data?.rowCount ?? 0} fila(s)
                            </span>
                          </div>
                        </div>
                      );
                    })()
                  ) : w.widgetType === 'summary' ? (
                    (() => {
                      const s = w.data?.summary;
                      if (!s) return null;
                      const range = s.max - s.min;
                      const avgPos =
                        range > 0 ? Math.max(4, Math.min(96, ((s.avg - s.min) / range) * 100)) : 50;
                      const prefix = w.config.prefix ?? '';
                      const suffix = w.config.suffix ?? '';
                      return (
                        <div className="p-5 space-y-4">
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                              <span className="block text-[11px] text-slate-500">Promedio</span>
                              <span className="text-base font-bold text-slate-950 tabular-nums">
                                {prefix}
                                {formatNumeric(s.avg)}
                                {suffix}
                              </span>
                            </div>
                            <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                              <span className="block text-[11px] text-slate-500">Suma total</span>
                              <span className="text-base font-bold text-blue-800 tabular-nums">
                                {prefix}
                                {formatNumeric(s.sum)}
                                {suffix}
                              </span>
                            </div>
                            <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                              <span className="block text-[11px] text-slate-500">Mínimo</span>
                              <span className="text-base font-semibold text-slate-900 tabular-nums">
                                {prefix}
                                {formatNumeric(s.min)}
                                {suffix}
                              </span>
                            </div>
                            <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                              <span className="block text-[11px] text-slate-500">Máximo</span>
                              <span className="text-base font-semibold text-slate-900 tabular-nums">
                                {prefix}
                                {formatNumeric(s.max)}
                                {suffix}
                              </span>
                            </div>
                          </div>

                          <div>
                            <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1.5 tabular-nums">
                              <span>
                                Rango ({prefix}
                                {formatNumeric(s.min)}
                                {suffix} – {prefix}
                                {formatNumeric(s.max)}
                                {suffix})
                              </span>
                              <span>{s.count} valores</span>
                            </div>
                            <div className="relative h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div className="absolute inset-y-0 left-0 right-0 bg-blue-100" />
                              <div
                                title={`Promedio: ${prefix}${formatNumeric(s.avg)}${suffix}`}
                                style={{ left: `${avgPos}%` }}
                                className="absolute top-0 bottom-0 w-1.5 -ml-0.5 bg-blue-700 rounded-full"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })()
                  ) : w.widgetType === 'bar' ? (
                    <div className="p-5">
                      {!w.data?.bars || w.data.bars.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay registros que coincidan con el filtro aplicado.'
                            : 'La tabla no tiene registros para agrupar.'}
                        </p>
                      ) : (
                        <>
                          <div className="w-full h-[240px] min-w-0">
                            <ResponsiveContainer width="100%" height={240}>
                              <BarChart
                                data={w.data.bars}
                                margin={{ top: 8, right: 12, left: -12, bottom: 8 }}
                              >
                                <CartesianGrid
                                  strokeDasharray="3 3"
                                  stroke="#e2e8f0"
                                  vertical={false}
                                />
                                <XAxis
                                  dataKey="label"
                                  tick={{ fontSize: 11, fill: '#475569' }}
                                  tickLine={false}
                                  axisLine={{ stroke: '#cbd5e1' }}
                                  interval={0}
                                  tickFormatter={(v: string) =>
                                    v.length > 14 ? `${v.slice(0, 12)}…` : v
                                  }
                                />
                                <YAxis
                                  tick={{ fontSize: 11, fill: '#64748b' }}
                                  tickLine={false}
                                  axisLine={false}
                                  width={48}
                                />
                                <Tooltip
                                  cursor={{ fill: '#f1f5f9' }}
                                  content={({ active, payload }) => {
                                    if (!active || !payload || payload.length === 0) return null;
                                    const item = payload[0]?.payload as
                                      | { label: string; value: number }
                                      | undefined;
                                    if (!item) return null;
                                    const total = w.data?.total ?? 0;
                                    const pct =
                                      total > 0
                                        ? ((Math.max(0, item.value) / total) * 100).toFixed(1)
                                        : '0.0';
                                    return (
                                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                        <div className="font-semibold text-slate-900">
                                          {item.label}
                                        </div>
                                        <div className="text-slate-700 font-mono tabular-nums">
                                          {formatNumeric(item.value)}{' '}
                                          <span className="text-slate-400">({pct}%)</span>
                                        </div>
                                      </div>
                                    );
                                  }}
                                />
                                <Bar
                                  dataKey="value"
                                  radius={[4, 4, 0, 0]}
                                  isAnimationActive={false}
                                  className="cursor-pointer"
                                  onClick={(barData) => {
                                    const label =
                                      (barData as { label?: string; payload?: { label?: string } })
                                        ?.payload?.label ?? (barData as { label?: string })?.label;
                                    if (label) {
                                      toggleQuickFilter(w.tableName, w.config.groupBy, label);
                                    }
                                  }}
                                >
                                  {w.data.bars.map((entry, barIdx) => {
                                    const isSelected = activeGroupFilter?.value === entry.label;
                                    const isDimmed =
                                      Boolean(activeGroupFilter) && !isSelected;
                                    return (
                                      <Cell
                                        key={entry.label}
                                        fill={
                                          isSelected
                                            ? '#1e3a8a'
                                            : CHART_PALETTE[barIdx % CHART_PALETTE.length]
                                        }
                                        fillOpacity={isDimmed ? 0.35 : 1}
                                      />
                                    );
                                  })}
                                </Bar>
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                          <div className="print:hidden mt-2 flex items-center justify-between text-[11px] text-slate-500">
                            <span>Haz clic en una barra para filtrar por esa categoría</span>
                            {w.data.total !== undefined && (
                              <span className="font-mono tabular-nums text-slate-600">
                                Total: {formatNumeric(w.data.total)}
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ) : w.widgetType === 'hbar' ? (
                    <div className="p-5">
                      {!w.data?.bars || w.data.bars.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay registros que coincidan con el filtro aplicado.'
                            : 'La tabla no tiene registros para agrupar.'}
                        </p>
                      ) : (
                        <>
                          <div
                            className="w-full min-w-0"
                            style={{ height: Math.max(200, Math.min(380, w.data.bars.length * 32 + 28)) }}
                          >
                            <ResponsiveContainer
                              width="100%"
                              height={Math.max(200, Math.min(380, w.data.bars.length * 32 + 28))}
                            >
                              <BarChart
                                data={w.data.bars}
                                layout="vertical"
                                margin={{ top: 4, right: 16, left: 8, bottom: 4 }}
                              >
                                <CartesianGrid
                                  strokeDasharray="3 3"
                                  stroke="#e2e8f0"
                                  horizontal={false}
                                />
                                <XAxis
                                  type="number"
                                  tick={{ fontSize: 11, fill: '#64748b' }}
                                  tickLine={false}
                                  axisLine={{ stroke: '#cbd5e1' }}
                                />
                                <YAxis
                                  type="category"
                                  dataKey="label"
                                  width={116}
                                  tick={{ fontSize: 11, fill: '#334155' }}
                                  tickLine={false}
                                  axisLine={false}
                                  tickFormatter={(v: string) =>
                                    v.length > 16 ? `${v.slice(0, 14)}…` : v
                                  }
                                />
                                <Tooltip
                                  cursor={{ fill: '#f1f5f9' }}
                                  content={({ active, payload }) => {
                                    if (!active || !payload || payload.length === 0) return null;
                                    const item = payload[0]?.payload as
                                      | { label: string; value: number }
                                      | undefined;
                                    if (!item) return null;
                                    const total = w.data?.total ?? 0;
                                    const pct =
                                      total > 0
                                        ? ((Math.max(0, item.value) / total) * 100).toFixed(1)
                                        : '0.0';
                                    return (
                                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                        <div className="font-semibold text-slate-900">
                                          {item.label}
                                        </div>
                                        <div className="text-slate-700 font-mono tabular-nums">
                                          {formatNumeric(item.value)}{' '}
                                          <span className="text-slate-400">({pct}%)</span>
                                        </div>
                                      </div>
                                    );
                                  }}
                                />
                                <Bar
                                  dataKey="value"
                                  radius={[0, 4, 4, 0]}
                                  isAnimationActive={false}
                                  className="cursor-pointer"
                                  onClick={(barData) => {
                                    const label =
                                      (barData as { label?: string; payload?: { label?: string } })
                                        ?.payload?.label ?? (barData as { label?: string })?.label;
                                    if (label) {
                                      toggleQuickFilter(w.tableName, w.config.groupBy, label);
                                    }
                                  }}
                                >
                                  {w.data.bars.map((entry, barIdx) => {
                                    const isSelected = activeGroupFilter?.value === entry.label;
                                    const isDimmed =
                                      Boolean(activeGroupFilter) && !isSelected;
                                    return (
                                      <Cell
                                        key={entry.label}
                                        fill={
                                          isSelected
                                            ? '#1e3a8a'
                                            : CHART_PALETTE[barIdx % CHART_PALETTE.length]
                                        }
                                        fillOpacity={isDimmed ? 0.35 : 1}
                                      />
                                    );
                                  })}
                                </Bar>
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                          <div className="print:hidden mt-2 flex items-center justify-between text-[11px] text-slate-500">
                            <span>Clic en una barra para filtrar</span>
                            {w.data.total !== undefined && (
                              <span className="font-mono tabular-nums text-slate-600">
                                Total: {formatNumeric(w.data.total)}
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ) : w.widgetType === 'pie' ? (
                    <div className="p-5">
                      {!w.data?.bars || w.data.bars.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay registros que coincidan con el filtro aplicado.'
                            : 'La tabla no tiene registros para agrupar.'}
                        </p>
                      ) : (
                        (() => {
                          const total =
                            w.data.total ??
                            w.data.bars.reduce((acc, b) => acc + Math.max(0, b.value), 0);
                          const isSolidPie = w.config.chartVariant === 'pie';
                          return (
                            <div className="grid grid-cols-1 sm:grid-cols-5 gap-4 items-center">
                              <div className="sm:col-span-2 h-[220px] min-w-0">
                                <ResponsiveContainer width="100%" height={220}>
                                  <PieChart>
                                    <Pie
                                      data={w.data.bars}
                                      dataKey="value"
                                      nameKey="label"
                                      cx="50%"
                                      cy="50%"
                                      innerRadius={isSolidPie ? 0 : 48}
                                      outerRadius={80}
                                      paddingAngle={isSolidPie ? 0 : 2}
                                      isAnimationActive={false}
                                      className="cursor-pointer"
                                      onClick={(sliceData) => {
                                        const label = (
                                          sliceData as {
                                            label?: string;
                                            payload?: { label?: string };
                                          }
                                        )?.payload?.label ?? (sliceData as { label?: string })?.label;
                                        if (label) {
                                          toggleQuickFilter(w.tableName, w.config.groupBy, label);
                                        }
                                      }}
                                    >
                                      {w.data.bars.map((entry, sliceIdx) => {
                                        const isSelected = activeGroupFilter?.value === entry.label;
                                        const isDimmed =
                                          Boolean(activeGroupFilter) && !isSelected;
                                        return (
                                          <Cell
                                            key={entry.label}
                                            fill={CHART_PALETTE[sliceIdx % CHART_PALETTE.length]}
                                            fillOpacity={isDimmed ? 0.35 : 1}
                                            stroke="#ffffff"
                                            strokeWidth={1.5}
                                          />
                                        );
                                      })}
                                    </Pie>
                                    <Tooltip
                                      content={({ active, payload }) => {
                                        if (!active || !payload || payload.length === 0) return null;
                                        const item = payload[0]?.payload as
                                          | { label: string; value: number }
                                          | undefined;
                                        if (!item) return null;
                                        const pct =
                                          total > 0
                                            ? ((Math.max(0, item.value) / total) * 100).toFixed(1)
                                            : '0.0';
                                        return (
                                          <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                            <div className="font-semibold text-slate-900">
                                              {item.label}
                                            </div>
                                            <div className="text-slate-700 font-mono tabular-nums">
                                              {formatNumeric(item.value)}{' '}
                                              <span className="text-slate-400">({pct}%)</span>
                                            </div>
                                          </div>
                                        );
                                      }}
                                    />
                                  </PieChart>
                                </ResponsiveContainer>
                              </div>

                              <div className="sm:col-span-3 space-y-1.5">
                                {w.data.bars.map((entry, sliceIdx) => {
                                  const pct =
                                    total > 0
                                      ? ((Math.max(0, entry.value) / total) * 100).toFixed(1)
                                      : '0.0';
                                  const isSelected = activeGroupFilter?.value === entry.label;
                                  const canFilter = entry.label !== 'Sin definir';
                                  return (
                                    <button
                                      key={entry.label}
                                      type="button"
                                      disabled={!canFilter}
                                      onClick={() =>
                                        toggleQuickFilter(w.tableName, w.config.groupBy, entry.label)
                                      }
                                      className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md text-xs text-left transition-colors ${
                                        isSelected
                                          ? 'bg-blue-50 text-blue-900 font-semibold'
                                          : canFilter
                                            ? 'hover:bg-slate-50 text-slate-700 cursor-pointer'
                                            : 'text-slate-500'
                                      }`}
                                    >
                                      <span className="flex items-center gap-2 min-w-0">
                                        <span
                                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                                          style={{
                                            backgroundColor:
                                              CHART_PALETTE[sliceIdx % CHART_PALETTE.length],
                                          }}
                                        />
                                        <span className="truncate">{entry.label}</span>
                                      </span>
                                      <span className="font-mono tabular-nums shrink-0 text-slate-800">
                                        {formatNumeric(entry.value)}{' '}
                                        <span className="text-slate-400">({pct}%)</span>
                                      </span>
                                    </button>
                                  );
                                })}
                                <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between px-2.5 text-[11px] text-slate-500">
                                  <span className="print:hidden">Clic para filtrar</span>
                                  <span className="font-mono tabular-nums font-medium text-slate-700">
                                    Total: {formatNumeric(total)}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })()
                      )}
                    </div>
                  ) : w.widgetType === 'line' ? (
                    <div className="p-5">
                      {!w.data?.series || w.data.series.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay registros que coincidan con el filtro aplicado.'
                            : 'La tabla no tiene registros para graficar.'}
                        </p>
                      ) : w.config.chartVariant === 'line' ? (
                        <div className="w-full h-[240px] min-w-0">
                          <ResponsiveContainer width="100%" height={240}>
                            <LineChart
                              data={w.data.series}
                              margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                            >
                              <CartesianGrid
                                strokeDasharray="3 3"
                                stroke="#e2e8f0"
                                vertical={false}
                              />
                              <XAxis
                                dataKey="label"
                                tick={{ fontSize: 11, fill: '#64748b' }}
                                tickLine={false}
                                axisLine={{ stroke: '#cbd5e1' }}
                                minTickGap={16}
                              />
                              <YAxis
                                tick={{ fontSize: 11, fill: '#64748b' }}
                                tickLine={false}
                                axisLine={false}
                                width={48}
                              />
                              <Tooltip
                                content={({ active, payload }) => {
                                  if (!active || !payload || payload.length === 0) return null;
                                  const pt = payload[0]?.payload as
                                    | { label: string; value: number }
                                    | undefined;
                                  if (!pt) return null;
                                  return (
                                    <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                      <div className="font-semibold text-slate-900">{pt.label}</div>
                                      <div className="text-blue-700 font-mono font-semibold tabular-nums">
                                        {formatNumeric(pt.value)}
                                      </div>
                                    </div>
                                  );
                                }}
                              />
                              <Line
                                type="monotone"
                                dataKey="value"
                                stroke="#1d4ed8"
                                strokeWidth={2.25}
                                dot={{ r: 3, fill: '#1d4ed8', strokeWidth: 0 }}
                                activeDot={{ r: 5, fill: '#1d4ed8', stroke: '#ffffff', strokeWidth: 2 }}
                                isAnimationActive={false}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      ) : (
                        <div className="w-full h-[240px] min-w-0">
                          <ResponsiveContainer width="100%" height={240}>
                            <AreaChart
                              data={w.data.series}
                              margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                            >
                              <defs>
                                <linearGradient id={`lineGrad-${w.id}`} x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="5%" stopColor="#0f766e" stopOpacity={0.2} />
                                  <stop offset="95%" stopColor="#0f766e" stopOpacity={0.01} />
                                </linearGradient>
                              </defs>
                              <CartesianGrid
                                strokeDasharray="3 3"
                                stroke="#e2e8f0"
                                vertical={false}
                              />
                              <XAxis
                                dataKey="label"
                                tick={{ fontSize: 11, fill: '#64748b' }}
                                tickLine={false}
                                axisLine={{ stroke: '#cbd5e1' }}
                                minTickGap={16}
                              />
                              <YAxis
                                tick={{ fontSize: 11, fill: '#64748b' }}
                                tickLine={false}
                                axisLine={false}
                                width={48}
                              />
                              <Tooltip
                                content={({ active, payload }) => {
                                  if (!active || !payload || payload.length === 0) return null;
                                  const pt = payload[0]?.payload as
                                    | { label: string; value: number }
                                    | undefined;
                                  if (!pt) return null;
                                  return (
                                    <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                      <div className="font-semibold text-slate-900">{pt.label}</div>
                                      <div className="text-teal-700 font-mono font-semibold tabular-nums">
                                        {formatNumeric(pt.value)}
                                      </div>
                                    </div>
                                  );
                                }}
                              />
                              <Area
                                type="monotone"
                                dataKey="value"
                                stroke="#0f766e"
                                strokeWidth={2.25}
                                fill={`url(#lineGrad-${w.id})`}
                                dot={{ r: 2.5, fill: '#0f766e', strokeWidth: 0 }}
                                activeDot={{ r: 5, fill: '#0f766e', stroke: '#ffffff', strokeWidth: 2 }}
                                isAnimationActive={false}
                              />
                            </AreaChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </div>
                  ) : w.widgetType === 'radar' ? (
                    <div className="p-5">
                      {!w.data?.bars || w.data.bars.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay registros que coincidan con el filtro aplicado.'
                            : 'La tabla no tiene registros para agrupar.'}
                        </p>
                      ) : (
                        <>
                          <div className="w-full h-[250px] min-w-0">
                            <ResponsiveContainer width="100%" height={250}>
                              <RadarChart cx="50%" cy="50%" outerRadius="72%" data={w.data.bars}>
                                <PolarGrid stroke="#e2e8f0" />
                                <PolarAngleAxis
                                  dataKey="label"
                                  tick={{ fontSize: 11, fill: '#475569' }}
                                  tickFormatter={(v: string) =>
                                    v.length > 14 ? `${v.slice(0, 12)}…` : v
                                  }
                                />
                                <PolarRadiusAxis
                                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                                  axisLine={false}
                                />
                                <Radar
                                  name={w.title}
                                  dataKey="value"
                                  stroke="#1d4ed8"
                                  strokeWidth={2}
                                  fill="#1d4ed8"
                                  fillOpacity={0.22}
                                  isAnimationActive={false}
                                />
                                <Tooltip
                                  content={({ active, payload }) => {
                                    if (!active || !payload || payload.length === 0) return null;
                                    const item = payload[0]?.payload as
                                      | { label: string; value: number }
                                      | undefined;
                                    if (!item) return null;
                                    return (
                                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                        <div className="font-semibold text-slate-900">
                                          {item.label}
                                        </div>
                                        <div className="text-blue-700 font-mono tabular-nums">
                                          {formatNumeric(item.value)}
                                        </div>
                                      </div>
                                    );
                                  }}
                                />
                              </RadarChart>
                            </ResponsiveContainer>
                          </div>
                          {w.data.total !== undefined && (
                            <div className="mt-1 flex items-center justify-end text-[11px] font-mono tabular-nums text-slate-600">
                              Total: {formatNumeric(w.data.total)}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ) : w.widgetType === 'scatter' ? (
                    <div className="p-5">
                      {!w.data?.points || w.data.points.length === 0 ? (
                        <p className="text-xs text-slate-500 py-8 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay puntos que coincidan con el filtro aplicado.'
                            : 'No hay valores numéricos suficientes para graficar.'}
                        </p>
                      ) : (
                        <>
                          <div className="w-full h-[240px] min-w-0">
                            <ResponsiveContainer width="100%" height={240}>
                              <ScatterChart margin={{ top: 8, right: 14, left: -10, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                                <XAxis
                                  type="number"
                                  dataKey="x"
                                  name={w.config.xColumn ?? 'X'}
                                  tick={{ fontSize: 11, fill: '#64748b' }}
                                  tickLine={false}
                                  axisLine={{ stroke: '#cbd5e1' }}
                                />
                                <YAxis
                                  type="number"
                                  dataKey="y"
                                  name={w.config.yColumn ?? 'Y'}
                                  tick={{ fontSize: 11, fill: '#64748b' }}
                                  tickLine={false}
                                  axisLine={false}
                                  width={48}
                                />
                                <ZAxis range={[48, 48]} />
                                <Tooltip
                                  cursor={{ strokeDasharray: '3 3' }}
                                  content={({ active, payload }) => {
                                    if (!active || !payload || payload.length === 0) return null;
                                    const pt = payload[0]?.payload as
                                      | { x: number; y: number; label: string }
                                      | undefined;
                                    if (!pt) return null;
                                    return (
                                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shadow-sm text-xs space-y-0.5">
                                        <div className="font-semibold text-slate-900">{pt.label}</div>
                                        <div className="text-slate-600 font-mono tabular-nums">
                                          {w.config.xColumn}: {formatNumeric(pt.x)}
                                        </div>
                                        <div className="text-blue-700 font-mono tabular-nums">
                                          {w.config.yColumn}: {formatNumeric(pt.y)}
                                        </div>
                                      </div>
                                    );
                                  }}
                                />
                                <Scatter
                                  data={w.data.points}
                                  fill="#1d4ed8"
                                  fillOpacity={0.78}
                                  isAnimationActive={false}
                                />
                              </ScatterChart>
                            </ResponsiveContainer>
                          </div>
                          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                            <span className="font-mono">
                              X: {w.config.xColumn} · Y: {w.config.yColumn}
                            </span>
                            <span>{w.data.points.length} punto(s)</span>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      {!w.data?.rows || w.data.rows.length === 0 ? (
                        <p className="p-6 text-xs text-slate-500 text-center">
                          {activeFilters.some((f) => f.table === w.tableName)
                            ? 'No hay filas que coincidan con el filtro aplicado.'
                            : 'Esta tabla aún no contiene filas.'}
                        </p>
                      ) : (
                        <>
                          <table className="w-full text-left border-collapse">
                            <thead>
                              <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-600">
                                {(w.data.columns ?? []).map((col) => (
                                  <th key={col} className="px-4 py-2 font-mono whitespace-nowrap">
                                    {col}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-xs">
                              {w.data.rows.map((r, rIdx) => (
                                <tr key={rIdx} className="hover:bg-slate-50/70">
                                  {(w.data?.columns ?? []).map((col) => (
                                    <td
                                      key={col}
                                      className="px-4 py-2.5 text-slate-800 max-w-[200px] truncate tabular-nums"
                                      title={
                                        r[col] === null || r[col] === undefined ? '' : String(r[col])
                                      }
                                    >
                                      {r[col] === null || r[col] === undefined ? (
                                        <span className="text-slate-400 italic">NULL</span>
                                      ) : (
                                        String(r[col])
                                      )}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div className="px-4 py-2 border-t border-slate-100 bg-slate-50/40 text-[11px] text-slate-500 tabular-nums">
                            Mostrando {w.data.rows.length} de{' '}
                            {w.data.totalRowCount ?? w.data.rows.length} fila(s)
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Modal Añadir / Editar widget */}
      {modalMode && (
        <div className="print:hidden fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {modalMode === 'create' ? 'Añadir widget al dashboard' : 'Configurar widget'}
              </h3>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveWidget}
              className="p-6 space-y-5 max-h-[80vh] overflow-y-auto"
            >
              <div>
                <span className="block text-sm font-medium text-slate-800 mb-2">
                  Tipo de widget y visualización
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {(
                    [
                      ['kpi', 'KPI', Hash],
                      ['gauge', 'Meta', Target],
                      ['summary', 'Resumen', Calculator],
                      ['bar', 'Barras vert.', BarChart3],
                      ['hbar', 'Ranking horiz.', AlignLeft],
                      ['pie', 'Circular', PieChartIcon],
                      ['line', 'Tendencia', TrendingUp],
                      ['radar', 'Radar', RadarIcon],
                      ['scatter', 'Dispersión', CircleDot],
                      ['table', 'Tabla', Table2],
                    ] as const
                  ).map(([typeKey, label, Icon]) => (
                    <button
                      key={typeKey}
                      type="button"
                      onClick={() => {
                        setFormType(typeKey);
                        if (modalMode === 'create') {
                          if (typeKey === 'table') setFormSpan(6);
                          else if (typeKey === 'line' || typeKey === 'scatter') setFormSpan(4);
                          else if (
                            typeKey === 'bar' ||
                            typeKey === 'hbar' ||
                            typeKey === 'pie' ||
                            typeKey === 'radar' ||
                            typeKey === 'summary'
                          ) {
                            setFormSpan(3);
                          } else {
                            setFormSpan(2);
                          }
                        }
                        if (formTable) applyTableDefaults(formTable, typeKey);
                      }}
                      className={`h-10 px-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                        formType === typeKey
                          ? 'border-blue-700 bg-blue-50 text-blue-800'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Tabla de datos
                  </label>
                  <select
                    required
                    value={formTable}
                    onChange={(e) => {
                      setFormTable(e.target.value);
                      applyTableDefaults(e.target.value, formType);
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                  >
                    {tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} ({t.rowCount} filas)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Ancho en el panel (6 columnas)
                  </label>
                  <select
                    value={formSpan}
                    onChange={(e) =>
                      setFormSpan(Number(e.target.value) as DashboardWidgetSpan)
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                  >
                    <option value={1}>1 columna (muy compacto · 1/6)</option>
                    <option value={2}>2 columnas (tercio · 2/6)</option>
                    <option value={3}>3 columnas (mitad · 3/6)</option>
                    <option value={4}>4 columnas (dos tercios · 4/6)</option>
                    <option value={5}>5 columnas (amplio · 5/6)</option>
                    <option value={6}>6 columnas (ancho completo)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1.5">
                  Título del widget
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Ej. Total facturado del mes"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>

              {/* Campos específicos según tipo */}
              {selectedTableMeta && (formType === 'kpi' || formType === 'gauge') && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Operación
                      </label>
                      <select
                        value={kpiAgg}
                        onChange={(e) =>
                          setKpiAgg(e.target.value as 'count' | 'sum' | 'avg' | 'min' | 'max')
                        }
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="count">Contar registros</option>
                        <option value="sum">Sumar columna</option>
                        <option value="avg">Promedio de columna</option>
                        <option value="min">Valor mínimo</option>
                        <option value="max">Valor máximo</option>
                      </select>
                    </div>

                    {kpiAgg !== 'count' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Columna a calcular
                        </label>
                        <select
                          value={kpiCol}
                          onChange={(e) => setKpiCol(e.target.value)}
                          className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                        >
                          {selectedTableMeta.columns
                            .filter((c) => !c.pk)
                            .map((c) => (
                              <option key={c.name} value={c.name}>
                                {c.name} ({c.type})
                              </option>
                            ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {formType === 'gauge' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Meta objetivo (para calcular % de cumplimiento)
                      </label>
                      <input
                        type="number"
                        step="any"
                        min="0.01"
                        required
                        value={gaugeTarget}
                        onChange={(e) => setGaugeTarget(e.target.value)}
                        placeholder="Ej. 10000"
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 tabular-nums"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Prefijo opcional
                      </label>
                      <input
                        type="text"
                        maxLength={12}
                        value={kpiPrefix}
                        onChange={(e) => setKpiPrefix(e.target.value)}
                        placeholder="Ej. $"
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Sufijo opcional
                      </label>
                      <input
                        type="text"
                        maxLength={16}
                        value={kpiSuffix}
                        onChange={(e) => setKpiSuffix(e.target.value)}
                        placeholder="Ej.  € o uds."
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedTableMeta && formType === 'summary' && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Columna numérica a resumir (Suma, Promedio, Mín, Máx)
                    </label>
                    <select
                      value={kpiCol}
                      onChange={(e) => setKpiCol(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                    >
                      {selectedTableMeta.columns
                        .filter((c) => !c.pk)
                        .map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.type})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Prefijo opcional
                      </label>
                      <input
                        type="text"
                        maxLength={12}
                        value={kpiPrefix}
                        onChange={(e) => setKpiPrefix(e.target.value)}
                        placeholder="Ej. $"
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Sufijo opcional
                      </label>
                      <input
                        type="text"
                        maxLength={16}
                        value={kpiSuffix}
                        onChange={(e) => setKpiSuffix(e.target.value)}
                        placeholder="Ej.  € o uds."
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedTableMeta &&
                (formType === 'bar' ||
                  formType === 'hbar' ||
                  formType === 'pie' ||
                  formType === 'line' ||
                  formType === 'radar') && (
                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          {formType === 'line'
                            ? 'Columna de eje temporal / serie'
                            : 'Agrupar por columna'}
                        </label>
                        <select
                          value={barGroupBy}
                          onChange={(e) => setBarGroupBy(e.target.value)}
                          className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                        >
                          {selectedTableMeta.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name} ({c.type})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Métrica a graficar
                        </label>
                        <select
                          value={barMetric}
                          onChange={(e) =>
                            setBarMetric(e.target.value as 'count' | 'sum' | 'avg')
                          }
                          className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                        >
                          <option value="count">Cantidad de registros</option>
                          <option value="sum">Suma de columna</option>
                          <option value="avg">Promedio de columna</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {barMetric !== 'count' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Columna numérica
                          </label>
                          <select
                            value={barValueCol}
                            onChange={(e) => setBarValueCol(e.target.value)}
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                          >
                            {selectedTableMeta.columns
                              .filter((c) => !c.pk)
                              .map((c) => (
                                <option key={c.name} value={c.name}>
                                  {c.name} ({c.type})
                                </option>
                              ))}
                          </select>
                        </div>
                      )}

                      {formType === 'line' && (
                        <>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Agrupación temporal
                            </label>
                            <select
                              value={lineGranularity}
                              onChange={(e) =>
                                setLineGranularity(e.target.value as 'raw' | 'day' | 'month')
                              }
                              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                            >
                              <option value="raw">Sin agrupar (valor exacto)</option>
                              <option value="day">Por día (YYYY-MM-DD)</option>
                              <option value="month">Por mes (YYYY-MM)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Estilo visual
                            </label>
                            <select
                              value={chartVariant === 'line' ? 'line' : 'area'}
                              onChange={(e) =>
                                setChartVariant(e.target.value === 'line' ? 'line' : 'area')
                              }
                              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                            >
                              <option value="area">Área sombreada</option>
                              <option value="line">Línea limpia</option>
                            </select>
                          </div>
                        </>
                      )}

                      {formType === 'pie' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Estilo circular
                          </label>
                          <select
                            value={chartVariant === 'pie' ? 'pie' : 'donut'}
                            onChange={(e) =>
                              setChartVariant(e.target.value === 'pie' ? 'pie' : 'donut')
                            }
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            <option value="donut">Anillo / Dona</option>
                            <option value="pie">Pastel sólido</option>
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          {formType === 'line' ? 'Puntos máximos' : 'Límite de categorías'}
                        </label>
                        <select
                          value={chartLimit}
                          onChange={(e) => setChartLimit(Number(e.target.value))}
                          className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                        >
                          {formType === 'line' ? (
                            <>
                              <option value={12}>12 puntos</option>
                              <option value={24}>24 puntos</option>
                              <option value={36}>36 puntos</option>
                            </>
                          ) : formType === 'hbar' ? (
                            <>
                              <option value={5}>Top 5 categorías</option>
                              <option value={8}>Top 8 categorías</option>
                              <option value={12}>Top 12 categorías</option>
                              <option value={15}>Top 15 categorías</option>
                            </>
                          ) : (
                            <>
                              <option value={5}>Top 5 categorías</option>
                              <option value={8}>Top 8 categorías</option>
                              <option value={10}>Top 10 categorías</option>
                              <option value={12}>Top 12 categorías</option>
                            </>
                          )}
                        </select>
                      </div>
                    </div>
                  </div>
                )}

              {selectedTableMeta && formType === 'scatter' && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Columna numérica Eje X
                      </label>
                      <select
                        value={scatterXCol}
                        onChange={(e) => setScatterXCol(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                      >
                        {selectedTableMeta.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.type})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Columna numérica Eje Y
                      </label>
                      <select
                        value={scatterYCol}
                        onChange={(e) => setScatterYCol(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                      >
                        {selectedTableMeta.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.type})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Etiqueta del punto (opcional)
                      </label>
                      <select
                        value={scatterLabelCol}
                        onChange={(e) => setScatterLabelCol(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                      >
                        <option value="">(Índice automático)</option>
                        {selectedTableMeta.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Máximo de puntos
                      </label>
                      <select
                        value={scatterLimit}
                        onChange={(e) => setScatterLimit(Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value={25}>25 puntos</option>
                        <option value={50}>50 puntos</option>
                        <option value={75}>75 puntos</option>
                        <option value={100}>100 puntos</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {selectedTableMeta && formType === 'table' && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-4">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <span className="block text-xs font-medium text-slate-700">
                        Columnas visibles ({tableCols.length}/24 máximo)
                      </span>
                      {selectedTableMeta.columns.length > 1 && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setTableCols(
                                selectedTableMeta.columns.slice(0, 24).map((c) => c.name)
                              )
                            }
                            className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Seleccionar todas
                          </button>
                          <span className="text-slate-300" aria-hidden="true">
                            |
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setTableCols(
                                selectedTableMeta.columns.slice(0, 5).map((c) => c.name)
                              )
                            }
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Primeras 5
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto pr-1">
                      {selectedTableMeta.columns.map((col) => {
                        const checked = tableCols.includes(col.name);
                        return (
                          <label
                            key={col.name}
                            className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  if (tableCols.length < 24) {
                                    setTableCols((prev) => [...prev, col.name]);
                                  }
                                } else if (tableCols.length > 1) {
                                  setTableCols((prev) => prev.filter((c) => c !== col.name));
                                }
                              }}
                              className="rounded border-slate-300 text-blue-700"
                            />
                            <span className="font-mono truncate">{col.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Ordenar por
                      </label>
                      <select
                        value={tableSortBy}
                        onChange={(e) => setTableSortBy(e.target.value)}
                        className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                      >
                        {selectedTableMeta.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Dirección
                      </label>
                      <select
                        value={tableSortDir}
                        onChange={(e) => setTableSortDir(e.target.value as 'ASC' | 'DESC')}
                        className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="DESC">Descendente</option>
                        <option value="ASC">Ascendente</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Filas
                      </label>
                      <select
                        value={tableLimit}
                        onChange={(e) => setTableLimit(Number(e.target.value))}
                        className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value={5}>5 filas</option>
                        <option value={10}>10 filas</option>
                        <option value={15}>15 filas</option>
                        <option value={20}>20 filas</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingWidget}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {savingWidget
                    ? 'Guardando...'
                    : modalMode === 'create'
                      ? 'Añadir widget'
                      : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
