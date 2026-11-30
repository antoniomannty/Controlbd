import React, { useMemo, useState } from 'react';
import { BarChart3, PieChart as PieChartIcon, TrendingUp } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AGGREGATION_LABELS,
  ComputedPivotResult,
  DatasetColumn,
  PivotAggregation,
  PivotChartConfig,
  PivotSheetConfig,
  PivotValueField,
  SHOW_AS_LABELS,
  computeAggregate,
  formatCellKey,
  formatMetricNumber,
} from '../lib/pivotEngine';

interface ReportChartPanelProps {
  sheet: PivotSheetConfig;
  columns: DatasetColumn[];
  result: ComputedPivotResult;
  onChangeChartType: (chartType: PivotSheetConfig['chartType']) => void;
  onChangeChartConfig?: (chartConfig: PivotChartConfig) => void;
  onDrillDown: (title: string, rows: Record<string, unknown>[]) => void;
}

const DEFAULT_CHART_CONFIG: PivotChartConfig = {
  categorySource: '__pivot__',
  selectedMetricId: '__auto__',
  directAgg: 'count',
  directValueCol: '',
  sortOrder: 'desc',
  topLimit: 10,
};

const CHART_PALETTE = [
  '#1d4ed8',
  '#0284c7',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#db2777',
  '#059669',
  '#475569',
];

function isNumericColType(type: string): boolean {
  const u = type.toUpperCase();
  return (
    u.includes('INT') ||
    u.includes('REAL') ||
    u.includes('FLOAT') ||
    u.includes('DOUBLE') ||
    u.includes('NUM')
  );
}

interface ChartDatum {
  name: string;
  fullName: string;
  rows: Record<string, unknown>[];
  [seriesKey: string]: string | number | Record<string, unknown>[];
}

interface CustomTooltipPayloadItem {
  name?: string;
  value?: number | string;
  color?: string;
  payload?: ChartDatum & { __pct?: number; value?: number };
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  label?: string;
  totalForPct?: number;
  formatter: (val: number) => string;
}

function ChartTooltipContent({
  active,
  payload,
  label,
  totalForPct,
  formatter,
}: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const firstPayload = payload[0]?.payload;
  const heading = firstPayload?.fullName || label || String(payload[0]?.name ?? '');

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 shadow-md text-xs max-w-xs">
      <div className="font-semibold text-slate-900 dark:text-white mb-1.5 break-words">
        {heading}
      </div>
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const numVal = typeof entry.value === 'number' ? entry.value : Number(entry.value ?? 0);
          const pct =
            typeof firstPayload?.__pct === 'number'
              ? firstPayload.__pct
              : totalForPct && totalForPct > 0 && payload.length === 1
                ? (numVal / totalForPct) * 100
                : null;
          return (
            <div key={idx} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                <span
                  className="w-2.5 h-2.5 rounded-xs shrink-0"
                  style={{ backgroundColor: entry.color || CHART_PALETTE[idx % CHART_PALETTE.length] }}
                />
                <span className="truncate">{entry.name}</span>
              </span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white shrink-0">
                {Number.isFinite(numVal) ? formatter(numVal) : '—'}
                {pct !== null && Number.isFinite(pct) && (
                  <span className="text-slate-500 dark:text-slate-400 font-normal ml-1">
                    ({pct.toFixed(1)}%)
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ReportChartPanel({
  sheet,
  columns,
  result,
  onChangeChartType,
  onChangeChartConfig,
  onDrillDown,
}: ReportChartPanelProps) {
  const [localChartConfig, setLocalChartConfig] = useState<PivotChartConfig>(
    sheet.chartConfig ?? DEFAULT_CHART_CONFIG
  );

  const currentChartConfig: PivotChartConfig = sheet.chartConfig ?? localChartConfig;
  const { categorySource, selectedMetricId, directAgg, directValueCol, sortOrder, topLimit } =
    currentChartConfig;

  const updateChartConfig = (partial: Partial<PivotChartConfig>) => {
    const next: PivotChartConfig = {
      ...currentChartConfig,
      ...partial,
    };
    if (!sheet.chartConfig) {
      setLocalChartConfig(next);
    }
    onChangeChartConfig?.(next);
  };

  const effectiveCategoryCol = useMemo(() => {
    if (categorySource === '__pivot__') return '__pivot__';
    return columns.some((c) => c.key === categorySource) ? categorySource : '__pivot__';
  }, [categorySource, columns]);

  const numericColumns = useMemo(
    () => columns.filter((c) => isNumericColType(c.type)),
    [columns]
  );

  const effectiveDirectValueCol = useMemo(() => {
    if (directValueCol && columns.some((c) => c.key === directValueCol)) {
      return directValueCol;
    }
    return numericColumns[0]?.key ?? columns[0]?.key ?? 'id';
  }, [directValueCol, columns, numericColumns]);

  const getFieldLabel = (key: string) => columns.find((c) => c.key === key)?.label ?? key;

  const getMetricLabel = (vf: PivotValueField) => {
    const base =
      vf.agg === 'count'
        ? 'Conteo'
        : `${AGGREGATION_LABELS[vf.agg]} · ${getFieldLabel(vf.field)}`;
    return vf.showAs === 'normal' ? base : `${base} (${SHOW_AS_LABELS[vf.showAs]})`;
  };

  const isPieLike = sheet.chartType === 'pie' || sheet.chartType === 'donut';
  const isDirectMode = effectiveCategoryCol !== '__pivot__';

  const activePivotSeries = useMemo(() => {
    if (isDirectMode) return [];
    const available = sheet.valueFields;
    if (available.length === 0) return [];
    if (isPieLike || (selectedMetricId !== '__auto__' && selectedMetricId !== '__all__')) {
      const found = available.find((v) => v.id === selectedMetricId) ?? available[0];
      return found ? [found] : [];
    }
    return available;
  }, [isDirectMode, sheet.valueFields, isPieLike, selectedMetricId]);

  const directMetricSpec: PivotValueField = useMemo(
    () => ({
      id: '__direct__',
      field: effectiveDirectValueCol,
      agg: directAgg,
      showAs: 'normal',
    }),
    [effectiveDirectValueCol, directAgg]
  );

  const directMetricLabel = useMemo(() => {
    if (directAgg === 'count') return 'Conteo de registros';
    return `${AGGREGATION_LABELS[directAgg]} · ${getFieldLabel(effectiveDirectValueCol)}`;
  }, [directAgg, effectiveDirectValueCol, columns]);

  const { chartData, seriesMeta, primarySeriesKey, primaryFormatter } = useMemo(() => {
    let rawItems: ChartDatum[] = [];
    let metas: { key: string; label: string; agg: PivotAggregation; showAs: PivotValueField['showAs'] }[] = [];

    if (isDirectMode) {
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const r of result.filteredRows) {
        const key = formatCellKey(r[effectiveCategoryCol]);
        const list = groups.get(key);
        if (list) list.push(r);
        else groups.set(key, [r]);
      }

      metas = [
        {
          key: directMetricLabel,
          label: directMetricLabel,
          agg: directMetricSpec.agg,
          showAs: 'normal',
        },
      ];

      for (const [catName, groupRows] of groups.entries()) {
        const val = computeAggregate(groupRows, directMetricSpec) ?? 0;
        rawItems.push({
          name: catName.length > 22 ? `${catName.slice(0, 20)}…` : catName,
          fullName: catName,
          rows: groupRows,
          [directMetricLabel]: val,
        });
      }
    } else {
      const topLevelRows = result.rows.filter((r) => r.level === 0);
      metas = activePivotSeries.map((vf) => {
        const lbl = getMetricLabel(vf);
        return { key: lbl, label: lbl, agg: vf.agg, showAs: vf.showAs };
      });

      for (const row of topLevelRows) {
        const entry: ChartDatum = {
          name: row.label.length > 22 ? `${row.label.slice(0, 20)}…` : row.label,
          fullName: row.label,
          rows: row.sourceRows,
        };
        for (const vf of activePivotSeries) {
          const lbl = getMetricLabel(vf);
          entry[lbl] = row.totals[vf.id]?.raw ?? 0;
        }
        rawItems.push(entry);
      }
    }

    const primaryKey = metas[0]?.key ?? 'Conteo';
    const primaryMeta = metas[0];
    const fmt = (v: number) =>
      formatMetricNumber(v, primaryMeta?.agg ?? 'count', primaryMeta?.showAs ?? 'normal');

    rawItems.sort((a, b) => {
      if (sortOrder === 'alpha') {
        return a.fullName.localeCompare(b.fullName, 'es', { numeric: true });
      }
      const va = Number(a[primaryKey] ?? 0);
      const vb = Number(b[primaryKey] ?? 0);
      return sortOrder === 'asc' ? va - vb : vb - va;
    });

    if (topLimit > 0 && rawItems.length > topLimit) {
      if (isPieLike && metas.length === 1) {
        const kept = rawItems.slice(0, Math.max(1, topLimit - 1));
        const rest = rawItems.slice(Math.max(1, topLimit - 1));
        const otherSum = rest.reduce((acc, item) => acc + Number(item[primaryKey] ?? 0), 0);
        const otherRows = rest.flatMap((item) => item.rows);
        if (otherSum > 0) {
          kept.push({
            name: `Otros (${rest.length})`,
            fullName: `Otros (${rest.length} categorías agrupadas)`,
            rows: otherRows,
            [primaryKey]: otherSum,
          });
        }
        rawItems = kept;
      } else {
        rawItems = rawItems.slice(0, topLimit);
      }
    }

    return {
      chartData: rawItems,
      seriesMeta: metas,
      primarySeriesKey: primaryKey,
      primaryFormatter: fmt,
    };
  }, [
    isDirectMode,
    effectiveCategoryCol,
    result.filteredRows,
    result.rows,
    directMetricLabel,
    directMetricSpec,
    activePivotSeries,
    sortOrder,
    topLimit,
    isPieLike,
    columns,
  ]);

  const singleSeriesTotal = useMemo(() => {
    return chartData.reduce((sum, d) => sum + Number(d[primarySeriesKey] ?? 0), 0);
  }, [chartData, primarySeriesKey]);

  const pieSlices = useMemo(() => {
    const positives = chartData
      .map((item) => ({
        ...item,
        value: Number(item[primarySeriesKey] ?? 0),
      }))
      .filter((item) => Number.isFinite(item.value) && item.value > 0);
    const total = positives.reduce((acc, item) => acc + item.value, 0);
    return {
      total,
      slices: positives.map((item, idx) => ({
        ...item,
        color: CHART_PALETTE[idx % CHART_PALETTE.length],
        __pct: total > 0 ? (item.value / total) * 100 : 0,
      })),
    };
  }, [chartData, primarySeriesKey]);

  const handleItemDrillDown = (datum: ChartDatum | undefined) => {
    if (!datum || !datum.rows || datum.rows.length === 0) return;
    onDrillDown(`${sheet.title} · ${datum.fullName}`, datum.rows);
  };

  return (
    <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
      {/* Toolbar de visualización */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg print:hidden">
            <button
              type="button"
              onClick={() => onChangeChartType('bar')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                sheet.chartType === 'bar'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Barras</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeChartType('horizontal_bar')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                sheet.chartType === 'horizontal_bar'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 rotate-90" />
              <span>Barras H.</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeChartType('pie')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                sheet.chartType === 'pie'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <PieChartIcon className="w-3.5 h-3.5" />
              <span>Pastel</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeChartType('donut')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                sheet.chartType === 'donut'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <PieChartIcon className="w-3.5 h-3.5" />
              <span>Anillo</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeChartType('line')}
              className={`h-7 px-2.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                sheet.chartType === 'line'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Líneas</span>
            </button>
          </div>
        </div>

        {/* Selectores de columna / métrica / orden */}
        <div className="flex flex-wrap items-center gap-2 text-xs print:hidden">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 dark:text-slate-400">Eje:</span>
            <select
              value={effectiveCategoryCol}
              onChange={(e) => updateChartConfig({ categorySource: e.target.value })}
              aria-label="Columna de categoría del gráfico"
              className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 max-w-[180px]"
            >
              <option value="__pivot__">
                Tabla dinámica (
                {sheet.rowFields.length > 0 ? getFieldLabel(sheet.rowFields[0]) : 'Resumen'})
              </option>
              {columns.map((c) => (
                <option key={`chart_cat_${c.key}`} value={c.key}>
                  {c.isCalculated ? `fx · ${c.label}` : `Columna: ${c.label}`}
                </option>
              ))}
            </select>
          </div>

          {!isDirectMode ? (
            sheet.valueFields.length > 1 && (
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 dark:text-slate-400">Valor:</span>
                <select
                  value={
                    isPieLike
                      ? (activePivotSeries[0]?.id ?? '')
                      : selectedMetricId
                  }
                  onChange={(e) => updateChartConfig({ selectedMetricId: e.target.value })}
                  aria-label="Métrica del gráfico"
                  className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 max-w-[190px]"
                >
                  {!isPieLike && <option value="__auto__">Todas las métricas</option>}
                  {sheet.valueFields.map((vf) => (
                    <option key={`cm_${vf.id}`} value={vf.id}>
                      {getMetricLabel(vf)}
                    </option>
                  ))}
                </select>
              </div>
            )
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Valor:</span>
              <select
                value={directAgg}
                onChange={(e) => {
                  const nextAgg = e.target.value as PivotAggregation;
                  const updates: Partial<PivotChartConfig> = { directAgg: nextAgg };
                  if (
                    nextAgg !== 'count' &&
                    nextAgg !== 'distinct' &&
                    !isNumericColType(
                      columns.find((c) => c.key === effectiveDirectValueCol)?.type ?? ''
                    ) &&
                    numericColumns[0]
                  ) {
                    updates.directValueCol = numericColumns[0].key;
                  }
                  updateChartConfig(updates);
                }}
                aria-label="Operación de cálculo del gráfico"
                className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
              >
                {Object.entries(AGGREGATION_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
              {directAgg !== 'count' && (
                <select
                  value={effectiveDirectValueCol}
                  onChange={(e) => updateChartConfig({ directValueCol: e.target.value })}
                  aria-label="Columna numérica del gráfico"
                  className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 max-w-[150px]"
                >
                  {columns.map((c) => (
                    <option key={`dvc_${c.key}`} value={c.key}>
                      {c.isCalculated ? `fx · ${c.label}` : c.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <select
            value={sortOrder}
            onChange={(e) =>
              updateChartConfig({ sortOrder: e.target.value as 'desc' | 'asc' | 'alpha' })
            }
            aria-label="Orden del gráfico"
            className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
          >
            <option value="desc">Mayor a menor</option>
            <option value="asc">Menor a mayor</option>
            <option value="alpha">Alfabético (A–Z)</option>
          </select>

          <select
            value={topLimit}
            onChange={(e) => updateChartConfig({ topLimit: Number(e.target.value) })}
            aria-label="Límite de categorías"
            className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
          >
            <option value={8}>Top 8</option>
            <option value={10}>Top 10</option>
            <option value={15}>Top 15</option>
            <option value={25}>Top 25</option>
            <option value={0}>Todas</option>
          </select>
        </div>
      </div>

      {/* Subtítulo limpio sin pills */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {isDirectMode
              ? `Agrupado por ${getFieldLabel(effectiveCategoryCol)}`
              : `Grupos de ${sheet.rowFields.length > 0 ? sheet.rowFields.map(getFieldLabel).join(' / ') : 'tabla dinámica'}`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{chartData.length} categorías mostradas</span>
          {seriesMeta.length === 1 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                Total: {primaryFormatter(isPieLike ? pieSlices.total : singleSeriesTotal)}
              </span>
            </>
          )}
        </div>
        <span className="hidden sm:inline text-slate-400">
          Haz clic en una barra o sector para ver sus registros
        </span>
      </div>

      {/* Lienzo Recharts */}
      {chartData.length === 0 ? (
        <div className="h-56 flex items-center justify-center rounded-lg border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500">
          No hay datos suficientes para generar el gráfico con los filtros actuales.
        </div>
      ) : isPieLike ? (
        pieSlices.slices.length === 0 ? (
          <div className="h-56 flex items-center justify-center rounded-lg border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500 px-4 text-center">
            Los gráficos de pastel y anillo requieren valores positivos mayores a 0 para calcular
            proporciones.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            <div className="lg:col-span-7 h-72 relative">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieSlices.slices}
                    dataKey="value"
                    nameKey="fullName"
                    cx="50%"
                    cy="50%"
                    innerRadius={sheet.chartType === 'donut' ? '54%' : 0}
                    outerRadius="84%"
                    paddingAngle={pieSlices.slices.length > 1 ? 1.5 : 0}
                    stroke="#ffffff"
                    strokeWidth={2}
                    onClick={(_, index) => handleItemDrillDown(pieSlices.slices[index])}
                    className="cursor-pointer focus:outline-none"
                  >
                    {pieSlices.slices.map((slice, idx) => (
                      <Cell key={`slice_${idx}`} fill={slice.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    content={
                      <ChartTooltipContent
                        totalForPct={pieSlices.total}
                        formatter={primaryFormatter}
                      />
                    }
                  />
                </PieChart>
              </ResponsiveContainer>
              {sheet.chartType === 'donut' && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-4">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Total</span>
                  <span className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-white max-w-[110px] truncate">
                    {primaryFormatter(pieSlices.total)}
                  </span>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
              {pieSlices.slices.map((slice, idx) => (
                <button
                  key={`${slice.fullName}_${idx}`}
                  type="button"
                  onClick={() => handleItemDrillDown(slice)}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer text-xs"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: slice.color }}
                    />
                    <span
                      className="text-slate-800 dark:text-slate-200 truncate"
                      title={slice.fullName}
                    >
                      {slice.fullName}
                    </span>
                  </span>
                  <span className="flex items-center gap-2.5 font-mono tabular-nums shrink-0">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {primaryFormatter(slice.value)}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 w-12 text-right">
                      {slice.__pct.toFixed(1)}%
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )
      ) : sheet.chartType === 'horizontal_bar' ? (
        <div
          className="w-full"
          style={{ height: `${Math.max(250, Math.min(440, chartData.length * 36 + 48))}px` }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={chartData}
              layout="vertical"
              margin={{ top: 8, right: 24, left: 12, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
              <XAxis
                type="number"
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v: number) => primaryFormatter(v)}
              />
              <YAxis
                type="category"
                dataKey="name"
                width={130}
                tick={{ fontSize: 11, fill: '#475569' }}
              />
              <Tooltip
                content={
                  <ChartTooltipContent
                    totalForPct={seriesMeta.length === 1 ? singleSeriesTotal : undefined}
                    formatter={primaryFormatter}
                  />
                }
              />
              {seriesMeta.length > 1 && <Legend wrapperStyle={{ fontSize: '12px' }} />}
              {seriesMeta.map((s, sIdx) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={CHART_PALETTE[sIdx % CHART_PALETTE.length]}
                  radius={[0, 4, 4, 0]}
                  className="cursor-pointer"
                  onClick={(_, idx) => handleItemDrillDown(chartData[idx])}
                >
                  {seriesMeta.length === 1 &&
                    chartData.map((_, cIdx) => (
                      <Cell
                        key={`hbar_${cIdx}`}
                        fill={CHART_PALETTE[cIdx % CHART_PALETTE.length]}
                      />
                    ))}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : sheet.chartType === 'line' ? (
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 10, right: 20, left: 4, bottom: 12 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v: number) => primaryFormatter(v)}
              />
              <Tooltip
                content={
                  <ChartTooltipContent
                    totalForPct={seriesMeta.length === 1 ? singleSeriesTotal : undefined}
                    formatter={primaryFormatter}
                  />
                }
              />
              {seriesMeta.length > 1 && <Legend wrapperStyle={{ fontSize: '12px' }} />}
              {seriesMeta.map((s, sIdx) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={CHART_PALETTE[sIdx % CHART_PALETTE.length]}
                  strokeWidth={2}
                  dot={{ r: 3.5 }}
                  activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 20, left: 4, bottom: 12 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v: number) => primaryFormatter(v)}
              />
              <Tooltip
                content={
                  <ChartTooltipContent
                    totalForPct={seriesMeta.length === 1 ? singleSeriesTotal : undefined}
                    formatter={primaryFormatter}
                  />
                }
              />
              {seriesMeta.length > 1 && <Legend wrapperStyle={{ fontSize: '12px' }} />}
              {seriesMeta.map((s, sIdx) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={CHART_PALETTE[sIdx % CHART_PALETTE.length]}
                  radius={[4, 4, 0, 0]}
                  className="cursor-pointer"
                  onClick={(_, idx) => handleItemDrillDown(chartData[idx])}
                >
                  {seriesMeta.length === 1 &&
                    chartData.map((_, cIdx) => (
                      <Cell
                        key={`vbar_${cIdx}`}
                        fill={CHART_PALETTE[cIdx % CHART_PALETTE.length]}
                      />
                    ))}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
