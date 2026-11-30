export type PivotAggregation = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'distinct';
export type PivotShowAs = 'normal' | 'pct_total' | 'pct_row' | 'pct_col';

export interface DatasetColumn {
  key: string;
  label: string;
  sourceTable: string;
  type: string;
  isCalculated?: boolean;
}

export interface PivotValueField {
  id: string;
  field: string;
  agg: PivotAggregation;
  showAs: PivotShowAs;
}

export interface PivotJoinRule {
  table: string;
  leftTable: string;
  leftColumn: string;
  rightColumn: string;
  joinKind: 'left' | 'inner';
}

export interface PivotFilterRule {
  field: string;
  selectedValues: string[];
}

export interface PivotChartConfig {
  categorySource: string;
  selectedMetricId: string;
  directAgg: PivotAggregation;
  directValueCol: string;
  sortOrder: 'desc' | 'asc' | 'alpha';
  topLimit: number;
}

export interface PivotSheetConfig {
  id: string;
  title: string;
  tables: string[];
  mode: 'single' | 'union' | 'join';
  joins: PivotJoinRule[];
  rowFields: string[];
  colField: string;
  valueFields: PivotValueField[];
  filters: PivotFilterRule[];
  search: string;
  showSubtotals: boolean;
  showRowTotals: boolean;
  showColTotals: boolean;
  sortBy: { target: 'label' | string; dir: 'asc' | 'desc' };
  topLimit: number;
  showChart: boolean;
  chartType: 'bar' | 'horizontal_bar' | 'pie' | 'donut' | 'line';
  chartConfig?: PivotChartConfig;
}

export interface SavedReportConfigPayload {
  sheets: PivotSheetConfig[];
  activeSheetId: string;
  viewMode: 'single' | 'all';
}

export interface SavedReportItem {
  id: number;
  name: string;
  config: SavedReportConfigPayload;
  created_at: string;
  updated_at: string;
}

export interface PivotCellValue {
  raw: number | null;
  display: string;
  rows: Record<string, unknown>[];
}

export interface PivotDisplayRow {
  id: string;
  label: string;
  level: number;
  path: string[];
  hasChildren: boolean;
  isParentSummary: boolean;
  rowCount: number;
  cells: Record<string, PivotCellValue>; // key: `${colKey}:::${valueField.id}`
  totals: Record<string, PivotCellValue>; // key: valueField.id
  sourceRows: Record<string, unknown>[];
}

export interface ComputedPivotResult {
  colKeys: string[];
  hasColSplit: boolean;
  rows: PivotDisplayRow[];
  grandTotalsByCol: Record<string, PivotCellValue>; // key: `${colKey}:::${valueField.id}`
  grandTotalsOverall: Record<string, PivotCellValue>; // key: valueField.id
  filteredRowCount: number;
  filteredRows: Record<string, unknown>[];
  distinctValuesByField: Record<string, string[]>;
}

export const AGGREGATION_LABELS: Record<PivotAggregation, string> = {
  count: 'Conteo',
  sum: 'Suma',
  avg: 'Promedio',
  min: 'Mínimo',
  max: 'Máximo',
  distinct: 'Únicos',
};

export const SHOW_AS_LABELS: Record<PivotShowAs, string> = {
  normal: 'Valor',
  pct_total: '% total gral.',
  pct_row: '% fila',
  pct_col: '% columna',
};

export function formatCellKey(val: unknown): string {
  if (val === null || val === undefined) return '(Vacío)';
  const str = String(val).trim();
  return str === '' ? '(Vacío)' : str;
}

function parseNumeric(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  const cleaned = String(val).trim().replace(/\s+/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function computeAggregate(rows: Record<string, unknown>[], vf: PivotValueField): number | null {
  if (vf.agg === 'count') {
    return rows.length;
  }
  if (vf.agg === 'distinct') {
    const set = new Set<string>();
    for (const r of rows) {
      const k = formatCellKey(r[vf.field]);
      if (k !== '(Vacío)') set.add(k);
    }
    return set.size;
  }
  const nums: number[] = [];
  for (const r of rows) {
    const n = parseNumeric(r[vf.field]);
    if (n !== null) nums.push(n);
  }
  if (nums.length === 0) return null;
  if (vf.agg === 'sum') return nums.reduce((a, b) => a + b, 0);
  if (vf.agg === 'avg') return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (vf.agg === 'min') return Math.min(...nums);
  if (vf.agg === 'max') return Math.max(...nums);
  return null;
}

export function formatMetricNumber(val: number | null, agg: PivotAggregation, showAs: PivotShowAs): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (showAs !== 'normal') {
    return `${val.toLocaleString('es-ES', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })}%`;
  }
  if (agg === 'count' || agg === 'distinct') {
    return Math.round(val).toLocaleString('es-ES');
  }
  const isWhole = Math.abs(val - Math.round(val)) < 1e-9;
  return val.toLocaleString('es-ES', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function applyShowAs(
  raw: number | null,
  denominator: number | null,
  vf: PivotValueField
): { value: number | null; display: string } {
  if (raw === null) return { value: null, display: '—' };
  if (vf.showAs === 'normal') {
    return { value: raw, display: formatMetricNumber(raw, vf.agg, 'normal') };
  }
  if (!denominator || denominator === 0) {
    return { value: 0, display: '0,0%' };
  }
  const pct = (raw / denominator) * 100;
  return { value: pct, display: formatMetricNumber(pct, vf.agg, vf.showAs) };
}

interface TreeGroup {
  key: string;
  path: string[];
  level: number;
  rows: Record<string, unknown>[];
  children: Map<string, TreeGroup>;
}

export function computePivotResult(
  sourceRows: Record<string, unknown>[],
  columns: DatasetColumn[],
  config: PivotSheetConfig,
  collapsedPaths: Set<string>
): ComputedPivotResult {
  // 1. Collect distinct values per column from unfiltered sourceRows for Excel filter dropdowns
  const distinctValuesByField: Record<string, string[]> = {};
  for (const col of columns) {
    const set = new Set<string>();
    for (const r of sourceRows) {
      set.add(formatCellKey(r[col.key]));
      if (set.size >= 150) break;
    }
    distinctValuesByField[col.key] = Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }

  // 2. Apply report filters + search
  const searchLower = config.search.trim().toLowerCase();
  const activeFilters = config.filters.filter((f) => f.selectedValues.length > 0);

  const filteredRows = sourceRows.filter((row) => {
    for (const f of activeFilters) {
      const valStr = formatCellKey(row[f.field]);
      if (!f.selectedValues.includes(valStr)) return false;
    }
    if (searchLower) {
      const matched = columns.some((c) => {
        const v = row[c.key];
        return v !== null && v !== undefined && String(v).toLowerCase().includes(searchLower);
      });
      if (!matched) return false;
    }
    return true;
  });

  const valueFields: PivotValueField[] =
    config.valueFields.length > 0
      ? config.valueFields
      : [{ id: 'default_count', field: columns[0]?.key ?? 'id', agg: 'count', showAs: 'normal' }];

  // 3. Determine column dimension keys (optional)
  const hasColSplit = Boolean(config.colField && columns.some((c) => c.key === config.colField));
  let colKeys: string[] = ['__all__'];
  const overflowColMap = new Map<string, string>();

  if (hasColSplit) {
    const colCounts = new Map<string, number>();
    for (const r of filteredRows) {
      const k = formatCellKey(r[config.colField]);
      colCounts.set(k, (colCounts.get(k) ?? 0) + 1);
    }
    const sortedCols = Array.from(colCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], 'es'))
      .map(([k]) => k);

    if (sortedCols.length > 24) {
      const top24 = Array.from(colCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 23)
        .map(([k]) => k);
      const topSet = new Set(top24);
      for (const k of sortedCols) {
        overflowColMap.set(k, topSet.has(k) ? k : 'Otros');
      }
      colKeys = [...top24.sort((a, b) => a.localeCompare(b, 'es')), 'Otros'];
    } else {
      colKeys = sortedCols.length > 0 ? sortedCols : ['(Sin datos)'];
    }
  }

  const getRowColKey = (r: Record<string, unknown>): string => {
    if (!hasColSplit) return '__all__';
    const raw = formatCellKey(r[config.colField]);
    return overflowColMap.get(raw) ?? raw;
  };

  // 4. Grand totals (needed upfront for % of total / % of column)
  const grandColRowsMap = new Map<string, Record<string, unknown>[]>();
  for (const ck of colKeys) grandColRowsMap.set(ck, []);
  for (const r of filteredRows) {
    const ck = getRowColKey(r);
    const arr = grandColRowsMap.get(ck);
    if (arr) arr.push(r);
  }

  const grandRawByCol = new Map<string, number | null>();
  const grandRawOverall = new Map<string, number | null>();

  for (const vf of valueFields) {
    grandRawOverall.set(vf.id, computeAggregate(filteredRows, vf));
    for (const ck of colKeys) {
      const ckRows = grandColRowsMap.get(ck) ?? [];
      grandRawByCol.set(`${ck}:::${vf.id}`, computeAggregate(ckRows, vf));
    }
  }

  const grandTotalsOverall: Record<string, PivotCellValue> = {};
  const grandTotalsByCol: Record<string, PivotCellValue> = {};

  for (const vf of valueFields) {
    const overallRaw = grandRawOverall.get(vf.id) ?? null;
    const overallDenom = vf.showAs === 'normal' ? null : overallRaw;
    const formattedOverall = applyShowAs(overallRaw, overallDenom, vf);
    grandTotalsOverall[vf.id] = {
      raw: formattedOverall.value,
      display: formattedOverall.display,
      rows: filteredRows,
    };

    for (const ck of colKeys) {
      const ckRows = grandColRowsMap.get(ck) ?? [];
      const colRaw = grandRawByCol.get(`${ck}:::${vf.id}`) ?? null;
      const denom =
        vf.showAs === 'pct_total' || vf.showAs === 'pct_row'
          ? overallRaw
          : vf.showAs === 'pct_col'
            ? colRaw
            : null;
      const formatted = applyShowAs(colRaw, denom, vf);
      grandTotalsByCol[`${ck}:::${vf.id}`] = {
        raw: formatted.value,
        display: formatted.display,
        rows: ckRows,
      };
    }
  }

  // 5. Build hierarchical row grouping tree
  const validRowFields = config.rowFields.filter((rf) => columns.some((c) => c.key === rf));
  const rootGroups = new Map<string, TreeGroup>();

  if (validRowFields.length === 0) {
    rootGroups.set('Total general', {
      key: 'Total general',
      path: ['Total general'],
      level: 0,
      rows: filteredRows,
      children: new Map(),
    });
  } else {
    for (const r of filteredRows) {
      let currentMap = rootGroups;
      const pathAcc: string[] = [];
      for (let lvl = 0; lvl < validRowFields.length; lvl++) {
        const field = validRowFields[lvl];
        const key = formatCellKey(r[field]);
        pathAcc.push(key);
        let group = currentMap.get(key);
        if (!group) {
          group = {
            key,
            path: [...pathAcc],
            level: lvl,
            rows: [],
            children: new Map(),
          };
          currentMap.set(key, group);
        }
        group.rows.push(r);
        currentMap = group.children;
      }
    }
  }

  const buildRowNode = (group: TreeGroup): PivotDisplayRow => {
    const byCol = new Map<string, Record<string, unknown>[]>();
    for (const ck of colKeys) byCol.set(ck, []);
    for (const r of group.rows) {
      const ck = getRowColKey(r);
      const bucket = byCol.get(ck);
      if (bucket) bucket.push(r);
    }

    const rowTotalsRaw = new Map<string, number | null>();
    for (const vf of valueFields) {
      rowTotalsRaw.set(vf.id, computeAggregate(group.rows, vf));
    }

    const cells: Record<string, PivotCellValue> = {};
    const totals: Record<string, PivotCellValue> = {};

    for (const vf of valueFields) {
      const rRaw = rowTotalsRaw.get(vf.id) ?? null;
      const gRaw = grandRawOverall.get(vf.id) ?? null;
      const totDenom =
        vf.showAs === 'pct_total' || vf.showAs === 'pct_col'
          ? gRaw
          : vf.showAs === 'pct_row'
            ? rRaw
            : null;
      const totFmt = applyShowAs(rRaw, totDenom, vf);
      totals[vf.id] = {
        raw: totFmt.value,
        display: totFmt.display,
        rows: group.rows,
      };

      for (const ck of colKeys) {
        const cellRows = byCol.get(ck) ?? [];
        const cRaw = computeAggregate(cellRows, vf);
        const colGrandRaw = grandRawByCol.get(`${ck}:::${vf.id}`) ?? null;
        const denom =
          vf.showAs === 'pct_total'
            ? gRaw
            : vf.showAs === 'pct_row'
              ? rRaw
              : vf.showAs === 'pct_col'
                ? colGrandRaw
                : null;
        const cellFmt = applyShowAs(cRaw, denom, vf);
        cells[`${ck}:::${vf.id}`] = {
          raw: cellFmt.value,
          display: cellFmt.display,
          rows: cellRows,
        };
      }
    }

    return {
      id: group.path.join('|||'),
      label: group.key,
      level: group.level,
      path: group.path,
      hasChildren: group.children.size > 0,
      isParentSummary: group.children.size > 0,
      rowCount: group.rows.length,
      cells,
      totals,
      sourceRows: group.rows,
    };
  };

  const sortGroupNodes = (groups: TreeGroup[]): TreeGroup[] => {
    const decorated = groups.map((g) => ({ group: g, row: buildRowNode(g) }));
    decorated.sort((a, b) => {
      const dirMult = config.sortBy.dir === 'asc' ? 1 : -1;
      if (config.sortBy.target === 'label') {
        return a.row.label.localeCompare(b.row.label, 'es') * dirMult;
      }
      // Sort by specific total or cell key
      const targetKey = config.sortBy.target;
      const valA =
        a.row.totals[targetKey]?.raw ??
        a.row.cells[targetKey]?.raw ??
        -Infinity;
      const valB =
        b.row.totals[targetKey]?.raw ??
        b.row.cells[targetKey]?.raw ??
        -Infinity;
      return ((valA ?? -Infinity) - (valB ?? -Infinity)) * dirMult;
    });
    return decorated.map((d) => d.group);
  };

  const outputRows: PivotDisplayRow[] = [];
  const visit = (groupsMap: Map<string, TreeGroup>, isTopLevel: boolean) => {
    let sorted = sortGroupNodes(Array.from(groupsMap.values()));
    if (isTopLevel && config.topLimit > 0) {
      sorted = sorted.slice(0, config.topLimit);
    }
    for (const g of sorted) {
      const displayRow = buildRowNode(g);
      outputRows.push(displayRow);
      if (g.children.size > 0 && !collapsedPaths.has(displayRow.id)) {
        visit(g.children, false);
      }
    }
  };

  visit(rootGroups, true);

  return {
    colKeys,
    hasColSplit,
    rows: outputRows,
    grandTotalsByCol,
    grandTotalsOverall,
    filteredRowCount: filteredRows.length,
    filteredRows,
    distinctValuesByField,
  };
}

function escapeCsvCell(value: string): string {
  if (/[;"\n\r,]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function exportPivotToCsv(
  config: PivotSheetConfig,
  result: ComputedPivotResult,
  columns: DatasetColumn[]
): void {
  const valueFields =
    config.valueFields.length > 0
      ? config.valueFields
      : [{ id: 'default_count', field: columns[0]?.key ?? 'id', agg: 'count' as const, showAs: 'normal' as const }];

  const getFieldLabel = (key: string) => columns.find((c) => c.key === key)?.label ?? key;
  const getMetricHeader = (vf: PivotValueField) => {
    const base =
      vf.agg === 'count'
        ? 'Conteo'
        : `${AGGREGATION_LABELS[vf.agg]} de ${getFieldLabel(vf.field)}`;
    return vf.showAs === 'normal' ? base : `${base} (${SHOW_AS_LABELS[vf.showAs]})`;
  };

  const rowHeaderLabel =
    config.rowFields.length > 0
      ? config.rowFields.map(getFieldLabel).join(' / ')
      : 'Resumen';

  const headerRow: string[] = [rowHeaderLabel];
  if (result.hasColSplit) {
    for (const ck of result.colKeys) {
      for (const vf of valueFields) {
        headerRow.push(
          valueFields.length > 1 ? `${ck} - ${getMetricHeader(vf)}` : ck
        );
      }
    }
    if (config.showRowTotals) {
      for (const vf of valueFields) {
        headerRow.push(`Total ${getMetricHeader(vf)}`);
      }
    }
  } else {
    for (const vf of valueFields) {
      headerRow.push(getMetricHeader(vf));
    }
  }

  const lines: string[] = [headerRow.map(escapeCsvCell).join(',')];

  for (const r of result.rows) {
    const indent = r.level > 0 ? `${'  '.repeat(r.level)}` : '';
    const line: string[] = [`${indent}${r.label}`];
    if (result.hasColSplit) {
      for (const ck of result.colKeys) {
        for (const vf of valueFields) {
          line.push(r.cells[`${ck}:::${vf.id}`]?.display ?? '—');
        }
      }
      if (config.showRowTotals) {
        for (const vf of valueFields) {
          line.push(r.totals[vf.id]?.display ?? '—');
        }
      }
    } else {
      for (const vf of valueFields) {
        line.push(r.totals[vf.id]?.display ?? '—');
      }
    }
    lines.push(line.map(escapeCsvCell).join(','));
  }

  if (config.showColTotals) {
    const totalLine: string[] = ['Total general'];
    if (result.hasColSplit) {
      for (const ck of result.colKeys) {
        for (const vf of valueFields) {
          totalLine.push(result.grandTotalsByCol[`${ck}:::${vf.id}`]?.display ?? '—');
        }
      }
      if (config.showRowTotals) {
        for (const vf of valueFields) {
          totalLine.push(result.grandTotalsOverall[vf.id]?.display ?? '—');
        }
      }
    } else {
      for (const vf of valueFields) {
        totalLine.push(result.grandTotalsOverall[vf.id]?.display ?? '—');
      }
    }
    lines.push(totalLine.map(escapeCsvCell).join(','));
  }

  const csvBody = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvBody], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const slug = config.title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  link.href = url;
  link.download = `${slug || 'tabla_dinamica'}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
