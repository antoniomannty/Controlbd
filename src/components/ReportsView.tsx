import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  Layers,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { ReportChartPanel } from './ReportChartPanel';
import {
  AGGREGATION_LABELS,
  ComputedPivotResult,
  DatasetColumn,
  PivotAggregation,
  PivotFilterRule,
  PivotJoinRule,
  PivotSheetConfig,
  PivotShowAs,
  PivotValueField,
  SHOW_AS_LABELS,
  SavedReportConfigPayload,
  SavedReportItem,
  computePivotResult,
  exportPivotToCsv,
  formatCellKey,
} from '../lib/pivotEngine';
import { TableMeta } from '../types';

interface ReportsViewProps {
  tables: TableMeta[];
  token: string | null;
}

interface DatasetState {
  columns: DatasetColumn[];
  rows: Record<string, unknown>[];
  totalSourceRows: number;
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

interface DrillDownState {
  title: string;
  columns: DatasetColumn[];
  rows: Record<string, unknown>[];
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function isNumericColType(type: string): boolean {
  const u = type.toUpperCase();
  return u.includes('INT') || u.includes('REAL') || u.includes('FLOAT') || u.includes('DOUBLE') || u.includes('NUM');
}

function buildSmartSheet(
  availableTables: TableMeta[],
  index: number,
  preferredTableName?: string
): PivotSheetConfig {
  const targetTable =
    (preferredTableName && availableTables.find((t) => t.name === preferredTableName)) ||
    availableTables[index % Math.max(1, availableTables.length)] ||
    availableTables[0];

  if (!targetTable) {
    return {
      id: makeId('sheet'),
      title: `Tabla Dinámica ${index + 1}`,
      tables: [],
      mode: 'single',
      joins: [],
      rowFields: [],
      colField: '',
      valueFields: [{ id: makeId('val'), field: 'id', agg: 'count', showAs: 'normal' }],
      filters: [],
      search: '',
      showSubtotals: true,
      showRowTotals: true,
      showColTotals: true,
      sortBy: { target: 'label', dir: 'asc' },
      topLimit: 0,
      showChart: true,
      chartType: 'bar',
    };
  }

  const nonPkCols = targetTable.columns.filter((c) => !c.pk);
  const textCol = nonPkCols.find((c) => !isNumericColType(c.type)) ?? nonPkCols[0] ?? targetTable.columns[0];
  const numCol = nonPkCols.find((c) => isNumericColType(c.type));

  const valueFields: PivotValueField[] = [
    { id: makeId('val'), field: textCol?.name ?? 'id', agg: 'count', showAs: 'normal' },
  ];
  if (numCol) {
    valueFields.push({
      id: makeId('val'),
      field: numCol.name,
      agg: 'sum',
      showAs: 'normal',
    });
  }

  return {
    id: makeId('sheet'),
    title: `Resumen: ${targetTable.name}`,
    tables: [targetTable.name],
    mode: 'single',
    joins: [],
    rowFields: textCol ? [textCol.name] : [],
    colField: '',
    valueFields,
    filters: [],
    search: '',
    showSubtotals: true,
    showRowTotals: true,
    showColTotals: true,
    sortBy: { target: valueFields[0].id, dir: 'desc' },
    topLimit: 0,
    showChart: true,
    chartType: 'bar',
  };
}

export function ReportsView({ tables: propTables, token }: ReportsViewProps) {
  const [schemaTables, setSchemaTables] = useState<TableMeta[]>(propTables);
  const [loadingSchema, setLoadingSchema] = useState<boolean>(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);

  const [sheets, setSheets] = useState<PivotSheetConfig[]>(() =>
    propTables.length > 0 ? [buildSmartSheet(propTables, 0)] : []
  );
  const [activeSheetId, setActiveSheetId] = useState<string>('');
  const [viewMode, setViewMode] = useState<'single' | 'all'>('single');

  const [datasetsBySheet, setDatasetsBySheet] = useState<Record<string, DatasetState>>({});
  const [collapsedBySheet, setCollapsedBySheet] = useState<Record<string, Set<string>>>({});
  const [openFilterField, setOpenFilterField] = useState<string | null>(null);
  const [drillDown, setDrillDown] = useState<DrillDownState | null>(null);

  const [savedReports, setSavedReports] = useState<SavedReportItem[]>([]);
  const [loadingSavedReports, setLoadingSavedReports] = useState<boolean>(false);
  const [activeSavedReportId, setActiveSavedReportId] = useState<number | null>(null);
  const [activeSavedReportName, setActiveSavedReportName] = useState<string>('');
  const [savedBaselineSig, setSavedBaselineSig] = useState<string | null>(null);
  const [showSavedReportsPanel, setShowSavedReportsPanel] = useState<boolean>(false);
  const [showSaveReportModal, setShowSaveReportModal] = useState<boolean>(false);
  const [saveModalMode, setSaveModalMode] = useState<'create' | 'rename' | 'saveAs'>('create');
  const [saveModalTargetId, setSaveModalTargetId] = useState<number | null>(null);
  const [saveReportNameInput, setSaveReportNameInput] = useState<string>('');
  const [savingReport, setSavingReport] = useState<boolean>(false);
  const [deletingSavedId, setDeletingSavedId] = useState<number | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);
  const [reportActionError, setReportActionError] = useState<string | null>(null);

  const loadSchemaTables = useCallback(async () => {
    if (!token) return;
    setLoadingSchema(true);
    setSchemaError(null);
    try {
      const data = await apiRequest<{ tables: TableMeta[] }>('/api/db/tables', { token });
      setSchemaTables(data.tables);
      setSheets((prev) => {
        if (prev.length === 0 && data.tables.length > 0) {
          const initial = buildSmartSheet(data.tables, 0);
          setActiveSheetId(initial.id);
          return [initial];
        }
        // Refresh defaults if first sheet had empty rowFields due to initial propTables without columns
        if (prev.length === 1 && prev[0].rowFields.length === 0 && data.tables.length > 0) {
          const targetName = prev[0].tables[0] || data.tables[0].name;
          const rebuilt = buildSmartSheet(data.tables, 0, targetName);
          const next = [{ ...rebuilt, id: prev[0].id }];
          setActiveSheetId(prev[0].id);
          return next;
        }
        return prev;
      });
    } catch (err) {
      setSchemaError(err instanceof Error ? err.message : 'No se pudieron cargar las tablas.');
    } finally {
      setLoadingSchema(false);
    }
  }, [token]);

  const loadSavedReports = useCallback(async () => {
    if (!token) return;
    setLoadingSavedReports(true);
    try {
      const data = await apiRequest<{ reports: SavedReportItem[] }>('/api/reports/saved', { token });
      setSavedReports(Array.isArray(data.reports) ? data.reports : []);
    } catch {
      // Keep UI usable even if saved list fails silently on initial mount
    } finally {
      setLoadingSavedReports(false);
    }
  }, [token]);

  useEffect(() => {
    loadSchemaTables();
    loadSavedReports();
  }, [loadSchemaTables, loadSavedReports]);

  useEffect(() => {
    if (!activeSheetId && sheets.length > 0) {
      setActiveSheetId(sheets[0].id);
    }
  }, [activeSheetId, sheets]);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === activeSheetId) ?? sheets[0] ?? null,
    [sheets, activeSheetId]
  );

  const currentConfigPayload = useMemo<SavedReportConfigPayload>(
    () => ({
      sheets,
      activeSheetId: activeSheet?.id ?? sheets[0]?.id ?? '',
      viewMode,
    }),
    [sheets, activeSheet, viewMode]
  );

  const currentConfigSig = useMemo(
    () => JSON.stringify(currentConfigPayload),
    [currentConfigPayload]
  );

  const hasUnsavedChanges =
    activeSavedReportId !== null &&
    savedBaselineSig !== null &&
    currentConfigSig !== savedBaselineSig;

  const fetchDatasetForSheet = useCallback(
    async (sheet: PivotSheetConfig) => {
      if (!token || sheet.tables.length === 0) return;

      setDatasetsBySheet((prev) => ({
        ...prev,
        [sheet.id]: {
          columns: prev[sheet.id]?.columns ?? [],
          rows: prev[sheet.id]?.rows ?? [],
          totalSourceRows: prev[sheet.id]?.totalSourceRows ?? 0,
          truncated: prev[sheet.id]?.truncated ?? false,
          loading: true,
          error: null,
        },
      }));

      try {
        const res = await apiRequest<{
          mode: 'single' | 'union' | 'join';
          columns: DatasetColumn[];
          rows: Record<string, unknown>[];
          totalSourceRows: number;
          truncated: boolean;
        }>('/api/reports/dataset', {
          method: 'POST',
          token,
          body: {
            tables: sheet.tables,
            mode: sheet.tables.length === 1 ? 'single' : sheet.mode,
            joins: sheet.joins,
          },
        });

        setDatasetsBySheet((prev) => ({
          ...prev,
          [sheet.id]: {
            columns: res.columns,
            rows: res.rows,
            totalSourceRows: res.totalSourceRows,
            truncated: res.truncated,
            loading: false,
            error: null,
          },
        }));

        // Ensure sheet fields match available columns cleanly
        setSheets((prev) =>
          prev.map((s) => {
            if (s.id !== sheet.id) return s;
            const validKeys = new Set(res.columns.map((c) => c.key));
            const filteredRows = s.rowFields.filter((f) => validKeys.has(f));
            const nextRows =
              filteredRows.length > 0
                ? filteredRows
                : res.columns.find((c) => c.key !== 'id' && !c.key.endsWith('.id'))
                  ? [res.columns.find((c) => c.key !== 'id' && !c.key.endsWith('.id'))!.key]
                  : res.columns[0]
                    ? [res.columns[0].key]
                    : [];

            const nextCol = s.colField && validKeys.has(s.colField) ? s.colField : '';
            const nextValues = s.valueFields.map((vf) =>
              validKeys.has(vf.field)
                ? vf
                : { ...vf, field: res.columns[0]?.key ?? 'id', agg: 'count' as const }
            );
            const nextFilters = s.filters.filter((f) => validKeys.has(f.field));

            return {
              ...s,
              rowFields: nextRows,
              colField: nextCol,
              valueFields:
                nextValues.length > 0
                  ? nextValues
                  : [
                      {
                        id: makeId('val'),
                        field: res.columns[0]?.key ?? 'id',
                        agg: 'count',
                        showAs: 'normal',
                      },
                    ],
              filters: nextFilters,
            };
          })
        );
      } catch (err) {
        setDatasetsBySheet((prev) => ({
          ...prev,
          [sheet.id]: {
            columns: prev[sheet.id]?.columns ?? [],
            rows: [],
            totalSourceRows: 0,
            truncated: false,
            loading: false,
            error: err instanceof Error ? err.message : 'Error al cargar datos del reporte.',
          },
        }));
      }
    },
    [token]
  );

  // Trigger dataset fetch whenever a sheet's tables/mode/joins signature changes
  const sheetDataSignatures = useMemo(
    () =>
      sheets.map((s) => ({
        id: s.id,
        sig: JSON.stringify({ tables: s.tables, mode: s.mode, joins: s.joins }),
        sheet: s,
      })),
    [sheets]
  );

  const [loadedSignatures, setLoadedSignatures] = useState<Record<string, string>>({});

  useEffect(() => {
    for (const item of sheetDataSignatures) {
      if (item.sheet.tables.length > 0 && loadedSignatures[item.id] !== item.sig) {
        setLoadedSignatures((prev) => ({ ...prev, [item.id]: item.sig }));
        fetchDatasetForSheet(item.sheet);
      }
    }
  }, [sheetDataSignatures, loadedSignatures, fetchDatasetForSheet]);

  function updateSheet(sheetId: string, updater: (prev: PivotSheetConfig) => PivotSheetConfig) {
    setSheets((prev) => prev.map((s) => (s.id === sheetId ? updater(s) : s)));
  }

  function handleAddSheet() {
    const nextIdx = sheets.length;
    const newSheet = buildSmartSheet(schemaTables, nextIdx);
    setSheets((prev) => [...prev, newSheet]);
    setActiveSheetId(newSheet.id);
    setViewMode('single');
    setOpenFilterField(null);
  }

  function handleDuplicateSheet(sheet: PivotSheetConfig) {
    const copy: PivotSheetConfig = {
      ...sheet,
      id: makeId('sheet'),
      title: `${sheet.title} (copia)`,
      valueFields: sheet.valueFields.map((vf) => ({ ...vf, id: makeId('val') })),
      joins: sheet.joins.map((j) => ({ ...j })),
      filters: sheet.filters.map((f) => ({ ...f, selectedValues: [...f.selectedValues] })),
      rowFields: [...sheet.rowFields],
      tables: [...sheet.tables],
      chartConfig: sheet.chartConfig ? { ...sheet.chartConfig } : undefined,
    };
    setSheets((prev) => [...prev, copy]);
    setActiveSheetId(copy.id);
    setViewMode('single');
  }

  function handleRemoveSheet(sheetId: string) {
    if (sheets.length <= 1) return;
    setSheets((prev) => {
      const next = prev.filter((s) => s.id !== sheetId);
      if (activeSheetId === sheetId && next.length > 0) {
        setActiveSheetId(next[0].id);
      }
      return next;
    });
  }

  function handleToggleTableInSheet(sheet: PivotSheetConfig, tableName: string) {
    updateSheet(sheet.id, (prev) => {
      const exists = prev.tables.includes(tableName);
      if (exists && prev.tables.length === 1) return prev;
      const nextTables = exists
        ? prev.tables.filter((t) => t !== tableName)
        : prev.tables.length >= 6
          ? prev.tables
          : [...prev.tables, tableName];

      const nextMode: PivotSheetConfig['mode'] =
        nextTables.length <= 1 ? 'single' : prev.mode === 'single' ? 'union' : prev.mode;

      // Build sensible default joins for any newly added table
      const baseTableName = nextTables[0];
      const baseMeta = schemaTables.find((t) => t.name === baseTableName);
      const nextJoins: PivotJoinRule[] = [];
      for (let i = 1; i < nextTables.length; i++) {
        const tName = nextTables[i];
        const existingJoin = prev.joins.find(
          (j) => j.table === tName && nextTables.slice(0, i).includes(j.leftTable)
        );
        if (existingJoin) {
          nextJoins.push(existingJoin);
        } else if (baseMeta) {
          const targetMeta = schemaTables.find((t) => t.name === tName);
          const sharedCol =
            targetMeta?.columns.find((rc) =>
              baseMeta.columns.some((lc) => lc.name.toLowerCase() === rc.name.toLowerCase())
            )?.name ??
            baseMeta.columns[0]?.name ??
            'id';
          nextJoins.push({
            table: tName,
            leftTable: baseTableName,
            leftColumn: sharedCol,
            rightColumn:
              targetMeta?.columns.find((c) => c.name.toLowerCase() === sharedCol.toLowerCase())
                ?.name ??
              targetMeta?.columns[0]?.name ??
              'id',
            joinKind: 'left',
          });
        }
      }

      return {
        ...prev,
        tables: nextTables,
        mode: nextMode,
        joins: nextJoins,
      };
    });
  }

  // Compute pivot results for all sheets (memoized)
  const computedBySheet = useMemo(() => {
    const out: Record<string, ComputedPivotResult> = {};
    for (const s of sheets) {
      const ds = datasetsBySheet[s.id];
      const collapsed = collapsedBySheet[s.id] ?? new Set<string>();
      out[s.id] = computePivotResult(ds?.rows ?? [], ds?.columns ?? [], s, collapsed);
    }
    return out;
  }, [sheets, datasetsBySheet, collapsedBySheet]);

  function toggleCollapseGroup(sheetId: string, groupId: string) {
    setCollapsedBySheet((prev) => {
      const current = new Set(prev[sheetId] ?? []);
      if (current.has(groupId)) current.delete(groupId);
      else current.add(groupId);
      return { ...prev, [sheetId]: current };
    });
  }

  function setAllCollapsed(sheetId: string, collapse: boolean) {
    if (!collapse) {
      setCollapsedBySheet((prev) => ({ ...prev, [sheetId]: new Set() }));
      return;
    }
    const result = computedBySheet[sheetId];
    if (!result) return;
    const parentIds = new Set(result.rows.filter((r) => r.hasChildren).map((r) => r.id));
    setCollapsedBySheet((prev) => ({ ...prev, [sheetId]: parentIds }));
  }

  function handleExportActiveCsv() {
    if (!activeSheet) return;
    const ds = datasetsBySheet[activeSheet.id];
    const res = computedBySheet[activeSheet.id];
    if (!ds || !res) return;
    exportPivotToCsv(activeSheet, res, ds.columns);
  }

  function handleRefreshAll() {
    loadSchemaTables();
    loadSavedReports();
    for (const s of sheets) {
      fetchDatasetForSheet(s);
    }
  }

  function openCreateSaveModal(mode: 'create' | 'saveAs') {
    setReportActionError(null);
    setSaveModalMode(mode);
    setSaveModalTargetId(null);
    const defaultName =
      mode === 'saveAs' && activeSavedReportName
        ? `${activeSavedReportName} (copia)`
        : activeSheet?.title || 'Reporte avanzado';
    setSaveReportNameInput(defaultName);
    setShowSaveReportModal(true);
  }

  function openRenameModal(report: SavedReportItem) {
    setReportActionError(null);
    setSaveModalMode('rename');
    setSaveModalTargetId(report.id);
    setSaveReportNameInput(report.name);
    setShowSaveReportModal(true);
  }

  async function handleSaveCurrentReport() {
    if (!token || sheets.length === 0) return;
    if (activeSavedReportId === null) {
      openCreateSaveModal('create');
      return;
    }
    setSavingReport(true);
    setReportActionError(null);
    setReportNotice(null);
    try {
      const res = await apiRequest<{ report: SavedReportItem }>(
        `/api/reports/saved/${activeSavedReportId}`,
        {
          method: 'PUT',
          token,
          body: {
            name: activeSavedReportName,
            config: currentConfigPayload,
          },
        }
      );
      setSavedReports((prev) =>
        [res.report, ...prev.filter((r) => r.id !== res.report.id)]
      );
      setSavedBaselineSig(currentConfigSig);
      setReportNotice(`Cambios guardados en «${res.report.name}».`);
    } catch (err) {
      setReportActionError(
        err instanceof Error ? err.message : 'No se pudieron guardar los cambios del reporte.'
      );
    } finally {
      setSavingReport(false);
    }
  }

  async function handleSubmitSaveModal(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    const trimmed = saveReportNameInput.trim();
    if (trimmed.length < 2 || trimmed.length > 100) {
      setReportActionError('El nombre del reporte debe tener entre 2 y 100 caracteres.');
      return;
    }

    setSavingReport(true);
    setReportActionError(null);
    setReportNotice(null);

    try {
      if (saveModalMode === 'rename' && saveModalTargetId !== null) {
        const res = await apiRequest<{ report: SavedReportItem }>(
          `/api/reports/saved/${saveModalTargetId}`,
          {
            method: 'PUT',
            token,
            body: { name: trimmed },
          }
        );
        setSavedReports((prev) =>
          prev.map((r) => (r.id === res.report.id ? res.report : r))
        );
        if (activeSavedReportId === res.report.id) {
          setActiveSavedReportName(res.report.name);
        }
        setShowSaveReportModal(false);
        setReportNotice(`Reporte renombrado a «${res.report.name}».`);
      } else {
        const res = await apiRequest<{ report: SavedReportItem }>('/api/reports/saved', {
          method: 'POST',
          token,
          body: {
            name: trimmed,
            config: currentConfigPayload,
          },
        });
        setSavedReports((prev) => [res.report, ...prev]);
        setActiveSavedReportId(res.report.id);
        setActiveSavedReportName(res.report.name);
        setSavedBaselineSig(currentConfigSig);
        setShowSaveReportModal(false);
        setReportNotice(`Reporte «${res.report.name}» guardado.`);
      }
    } catch (err) {
      setReportActionError(
        err instanceof Error ? err.message : 'No se pudo guardar la configuración.'
      );
    } finally {
      setSavingReport(false);
    }
  }

  function handleLoadSavedReport(report: SavedReportItem) {
    const rawSheets = Array.isArray(report.config?.sheets) ? report.config.sheets : [];
    if (rawSheets.length === 0) {
      setReportActionError('El reporte guardado no contiene hojas válidas.');
      return;
    }
    const loadedSheets: PivotSheetConfig[] = rawSheets.map((s) => ({
      ...s,
      joins: Array.isArray(s.joins) ? s.joins.map((j) => ({ ...j })) : [],
      rowFields: Array.isArray(s.rowFields) ? [...s.rowFields] : [],
      tables: Array.isArray(s.tables) ? [...s.tables] : [],
      valueFields: Array.isArray(s.valueFields) ? s.valueFields.map((vf) => ({ ...vf })) : [],
      filters: Array.isArray(s.filters)
        ? s.filters.map((f) => ({ ...f, selectedValues: [...(f.selectedValues ?? [])] }))
        : [],
      chartConfig: s.chartConfig ? { ...s.chartConfig } : undefined,
    }));

    const nextActiveId = loadedSheets.some((s) => s.id === report.config?.activeSheetId)
      ? report.config.activeSheetId
      : loadedSheets[0].id;
    const nextViewMode: 'single' | 'all' = report.config?.viewMode === 'all' ? 'all' : 'single';

    setDatasetsBySheet({});
    setLoadedSignatures({});
    setCollapsedBySheet({});
    setOpenFilterField(null);
    setDrillDown(null);

    setSheets(loadedSheets);
    setActiveSheetId(nextActiveId);
    setViewMode(nextViewMode);
    setActiveSavedReportId(report.id);
    setActiveSavedReportName(report.name);
    setSavedBaselineSig(
      JSON.stringify({
        sheets: loadedSheets,
        activeSheetId: nextActiveId,
        viewMode: nextViewMode,
      })
    );
    setShowSavedReportsPanel(false);
    setReportActionError(null);
    setReportNotice(`Reporte «${report.name}» abierto.`);
  }

  async function handleDeleteSavedReport(report: SavedReportItem) {
    if (!token) return;
    setDeletingSavedId(report.id);
    setReportActionError(null);
    setReportNotice(null);
    try {
      await apiRequest(`/api/reports/saved/${report.id}`, {
        method: 'DELETE',
        token,
      });
      setSavedReports((prev) => prev.filter((r) => r.id !== report.id));
      if (activeSavedReportId === report.id) {
        setActiveSavedReportId(null);
        setActiveSavedReportName('');
        setSavedBaselineSig(null);
      }
      setReportNotice(`Reporte «${report.name}» eliminado.`);
    } catch (err) {
      setReportActionError(
        err instanceof Error ? err.message : 'No se pudo eliminar el reporte guardado.'
      );
    } finally {
      setDeletingSavedId(null);
    }
  }

  function handleNewBlankReport() {
    const fresh = buildSmartSheet(schemaTables, 0);
    setDatasetsBySheet({});
    setLoadedSignatures({});
    setCollapsedBySheet({});
    setOpenFilterField(null);
    setDrillDown(null);
    setSheets(schemaTables.length > 0 ? [fresh] : []);
    setActiveSheetId(schemaTables.length > 0 ? fresh.id : '');
    setViewMode('single');
    setActiveSavedReportId(null);
    setActiveSavedReportName('');
    setSavedBaselineSig(null);
    setReportActionError(null);
    setReportNotice('Nuevo reporte en blanco iniciado.');
  }

  function renderPivotTableCard(sheet: PivotSheetConfig, showHeaderActions: boolean) {
    const ds: DatasetState = datasetsBySheet[sheet.id] ?? {
      columns: [],
      rows: [],
      totalSourceRows: 0,
      truncated: false,
      loading: false,
      error: null,
    };
    const result = computedBySheet[sheet.id];
    const collapsedSet = collapsedBySheet[sheet.id] ?? new Set<string>();
    const hasMultiLevel = sheet.rowFields.length > 1;

    const getFieldLabel = (key: string) => ds.columns.find((c) => c.key === key)?.label ?? key;
    const getMetricLabel = (vf: PivotValueField) => {
      const base =
        vf.agg === 'count'
          ? 'Conteo'
          : `${AGGREGATION_LABELS[vf.agg]} · ${getFieldLabel(vf.field)}`;
      return vf.showAs === 'normal' ? base : `${base} (${SHOW_AS_LABELS[vf.showAs]})`;
    };

    return (
      <div
        key={sheet.id}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
      >
        {/* Sheet Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            {showHeaderActions ? (
              <input
                type="text"
                value={sheet.title}
                onChange={(e) =>
                  updateSheet(sheet.id, (prev) => ({ ...prev, title: e.target.value }))
                }
                aria-label="Título de la tabla dinámica"
                className="w-full max-w-md text-base font-semibold text-slate-900 dark:text-white bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-600 focus:outline-none pb-0.5"
              />
            ) : (
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {sheet.title}
              </h2>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                {sheet.tables.length === 1
                  ? `Tabla: ${sheet.tables[0]}`
                  : `Tablas (${sheet.tables.length}): ${sheet.tables.join(', ')}`}
              </span>
              {sheet.tables.length > 1 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {sheet.mode === 'join' ? 'Combinación relacional (JOIN)' : 'Unión consolidada'}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {result?.filteredRowCount ?? 0} de {ds.totalSourceRows} registros
              </span>
              {ds.truncated && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 dark:text-amber-400">
                    Muestra de hasta 3.000 filas
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {showHeaderActions && (
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={sheet.search}
                  onChange={(e) =>
                    updateSheet(sheet.id, (prev) => ({ ...prev, search: e.target.value }))
                  }
                  placeholder="Filtrar filas..."
                  className="h-8 pl-8 pr-2.5 w-44 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            )}

            {hasMultiLevel && (
              <div className="flex items-center border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAllCollapsed(sheet.id, false)}
                  className="h-8 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  Expandir
                </button>
                <button
                  type="button"
                  onClick={() => setAllCollapsed(sheet.id, true)}
                  className="h-8 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 border-l border-slate-200 dark:border-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Contraer
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                updateSheet(sheet.id, (prev) => ({ ...prev, showChart: !prev.showChart }))
              }
              className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                sheet.showChart
                  ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Gráfico</span>
            </button>

            <button
              type="button"
              onClick={() => exportPivotToCsv(sheet, result, ds.columns)}
              className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>

            {showHeaderActions && (
              <button
                type="button"
                onClick={() => handleDuplicateSheet(sheet)}
                title="Duplicar tabla dinámica"
                className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Duplicar</span>
              </button>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 border-b border-slate-200 dark:border-slate-800 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/50 dark:bg-slate-900/50">
          <div className="px-5 py-3">
            <span className="text-xs text-slate-500 dark:text-slate-400 block">
              Registros analizados
            </span>
            <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
              {(result?.filteredRowCount ?? 0).toLocaleString('es-ES')}
            </span>
          </div>
          <div className="px-5 py-3">
            <span className="text-xs text-slate-500 dark:text-slate-400 block">
              Grupos en tabla
            </span>
            <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
              {(result?.rows.filter((r) => r.level === 0).length ?? 0).toLocaleString('es-ES')}
            </span>
          </div>
          {sheet.valueFields.slice(0, 2).map((vf) => (
            <div key={vf.id} className="px-5 py-3">
              <span className="text-xs text-slate-500 dark:text-slate-400 block truncate">
                {getMetricLabel(vf)}
              </span>
              <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
                {result?.grandTotalsOverall[vf.id]?.display ?? '—'}
              </span>
            </div>
          ))}
        </div>

        {/* Visualización interactiva (Recharts: Barras, Barras H., Pastel, Anillo, Líneas) */}
        {sheet.showChart && result && !ds.loading && !ds.error && (
          <ReportChartPanel
            sheet={sheet}
            columns={ds.columns}
            result={result}
            onChangeChartType={(chartType) =>
              updateSheet(sheet.id, (prev) => ({ ...prev, chartType }))
            }
            onChangeChartConfig={(chartConfig) =>
              updateSheet(sheet.id, (prev) => ({ ...prev, chartConfig }))
            }
            onDrillDown={(title, rows) =>
              setDrillDown({
                title,
                columns: ds.columns,
                rows,
              })
            }
          />
        )}

        {/* Loading / Error / Empty / Pivot Matrix */}
        {ds.loading ? (
          <div className="p-6 space-y-2.5">
            <div className="h-9 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
            <div className="h-9 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
            <div className="h-9 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
          </div>
        ) : ds.error ? (
          <div className="p-6 text-sm text-red-700 dark:text-red-400 bg-red-50/50 dark:bg-red-950/20">
            {ds.error}
          </div>
        ) : !result || result.rows.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              No hay registros que coincidan con la configuración actual.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Ajusta los filtros activos o selecciona otra tabla de origen.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                {result.hasColSplit && sheet.valueFields.length > 1 ? (
                  <>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                      <th
                        rowSpan={2}
                        className="px-4 py-2.5 font-semibold border-r border-slate-200 dark:border-slate-700 whitespace-nowrap"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            updateSheet(sheet.id, (prev) => ({
                              ...prev,
                              sortBy: {
                                target: 'label',
                                dir:
                                  prev.sortBy.target === 'label' && prev.sortBy.dir === 'asc'
                                    ? 'desc'
                                    : 'asc',
                              },
                            }))
                          }
                          className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                        >
                          <span>
                            {sheet.rowFields.length > 0
                              ? sheet.rowFields.map(getFieldLabel).join(' / ')
                              : 'Resumen'}
                          </span>
                          <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </button>
                      </th>
                      {result.colKeys.map((ck) => (
                        <th
                          key={ck}
                          colSpan={sheet.valueFields.length}
                          className="px-3 py-2 font-semibold text-center border-r border-slate-200 dark:border-slate-700 whitespace-nowrap"
                        >
                          {ck}
                        </th>
                      ))}
                      {sheet.showRowTotals && (
                        <th
                          colSpan={sheet.valueFields.length}
                          className="px-3 py-2 font-semibold text-center bg-slate-100/80 dark:bg-slate-800 whitespace-nowrap"
                        >
                          Total general
                        </th>
                      )}
                    </tr>
                    <tr className="bg-slate-50/70 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                      {result.colKeys.map((ck) =>
                        sheet.valueFields.map((vf) => (
                          <th
                            key={`${ck}_${vf.id}`}
                            className="px-3 py-2 font-medium text-right border-r border-slate-200/70 dark:border-slate-700/70 whitespace-nowrap"
                          >
                            {getMetricLabel(vf)}
                          </th>
                        ))
                      )}
                      {sheet.showRowTotals &&
                        sheet.valueFields.map((vf) => (
                          <th
                            key={`tot_${vf.id}`}
                            className="px-3 py-2 font-semibold text-right bg-slate-100/80 dark:bg-slate-800 whitespace-nowrap"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                updateSheet(sheet.id, (prev) => ({
                                  ...prev,
                                  sortBy: {
                                    target: vf.id,
                                    dir:
                                      prev.sortBy.target === vf.id && prev.sortBy.dir === 'desc'
                                        ? 'asc'
                                        : 'desc',
                                  },
                                }))
                              }
                              className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                            >
                              <span>{getMetricLabel(vf)}</span>
                              <ArrowUpDown className="w-3 h-3 opacity-60" />
                            </button>
                          </th>
                        ))}
                    </tr>
                  </>
                ) : (
                  <tr className="bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          updateSheet(sheet.id, (prev) => ({
                            ...prev,
                            sortBy: {
                              target: 'label',
                              dir:
                                prev.sortBy.target === 'label' && prev.sortBy.dir === 'asc'
                                  ? 'desc'
                                  : 'asc',
                            },
                          }))
                        }
                        className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                      >
                        <span>
                          {sheet.rowFields.length > 0
                            ? sheet.rowFields.map(getFieldLabel).join(' / ')
                            : 'Resumen'}
                        </span>
                        <ArrowUpDown className="w-3 h-3 opacity-60" />
                      </button>
                    </th>
                    {result.hasColSplit ? (
                      <>
                        {result.colKeys.map((ck) => {
                          const vf = sheet.valueFields[0];
                          return (
                            <th key={ck} className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() =>
                                  updateSheet(sheet.id, (prev) => ({
                                    ...prev,
                                    sortBy: {
                                      target: `${ck}:::${vf.id}`,
                                      dir:
                                        prev.sortBy.target === `${ck}:::${vf.id}` &&
                                        prev.sortBy.dir === 'desc'
                                          ? 'asc'
                                          : 'desc',
                                    },
                                  }))
                                }
                                className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                              >
                                <span>{ck}</span>
                                <ArrowUpDown className="w-3 h-3 opacity-60" />
                              </button>
                            </th>
                          );
                        })}
                        {sheet.showRowTotals && (
                          <th className="px-4 py-2.5 font-semibold text-right bg-slate-100/80 dark:bg-slate-800 whitespace-nowrap">
                            Total general
                          </th>
                        )}
                      </>
                    ) : (
                      sheet.valueFields.map((vf) => (
                        <th key={vf.id} className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              updateSheet(sheet.id, (prev) => ({
                                ...prev,
                                sortBy: {
                                  target: vf.id,
                                  dir:
                                    prev.sortBy.target === vf.id && prev.sortBy.dir === 'desc'
                                      ? 'asc'
                                      : 'desc',
                                },
                              }))
                            }
                            className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                          >
                            <span>{getMetricLabel(vf)}</span>
                            <ArrowUpDown className="w-3 h-3 opacity-60" />
                          </button>
                        </th>
                      ))
                    )}
                  </tr>
                )}
              </thead>

              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
                {result.rows.map((row) => {
                  const isCollapsed = collapsedSet.has(row.id);
                  const isParent = row.hasChildren && sheet.showSubtotals;
                  return (
                    <tr
                      key={row.id}
                      className={`transition-colors ${
                        row.level === 0 && row.hasChildren
                          ? 'bg-slate-50/70 dark:bg-slate-800/30 font-semibold'
                          : 'hover:bg-blue-50/40 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td
                        className="px-4 py-2.5 whitespace-nowrap"
                        style={{ paddingLeft: `${16 + row.level * 20}px` }}
                      >
                        <div className="flex items-center gap-1.5">
                          {row.hasChildren ? (
                            <button
                              type="button"
                              onClick={() => toggleCollapseGroup(sheet.id, row.id)}
                              aria-label={isCollapsed ? 'Expandir grupo' : 'Contraer grupo'}
                              className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              {isCollapsed ? (
                                <ChevronRight className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          ) : (
                            <span className="w-4 inline-block" />
                          )}
                          <span className={row.level > 0 ? 'text-slate-700 dark:text-slate-300' : ''}>
                            {row.label}
                          </span>
                        </div>
                      </td>

                      {result.hasColSplit ? (
                        <>
                          {result.colKeys.map((ck) =>
                            sheet.valueFields.map((vf) => {
                              const cell = row.cells[`${ck}:::${vf.id}`];
                              const canDrill = (cell?.rows.length ?? 0) > 0;
                              return (
                                <td
                                  key={`${ck}_${vf.id}`}
                                  className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap"
                                >
                                  {canDrill ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDrillDown({
                                          title: `${sheet.title} · ${row.path.join(' / ')} · ${ck}`,
                                          columns: ds.columns,
                                          rows: cell.rows,
                                        })
                                      }
                                      title="Ver registros de esta celda"
                                      className={`hover:text-blue-700 hover:underline cursor-pointer ${
                                        isParent ? 'font-semibold' : ''
                                      }`}
                                    >
                                      {cell.display}
                                    </button>
                                  ) : (
                                    <span className="text-slate-400">{cell?.display ?? '—'}</span>
                                  )}
                                </td>
                              );
                            })
                          )}
                          {sheet.showRowTotals &&
                            sheet.valueFields.map((vf) => {
                              const tot = row.totals[vf.id];
                              return (
                                <td
                                  key={`tot_${vf.id}`}
                                  className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold bg-slate-50/70 dark:bg-slate-800/40 whitespace-nowrap"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDrillDown({
                                        title: `${sheet.title} · ${row.path.join(' / ')}`,
                                        columns: ds.columns,
                                        rows: tot?.rows ?? row.sourceRows,
                                      })
                                    }
                                    className="hover:text-blue-700 hover:underline cursor-pointer"
                                  >
                                    {tot?.display ?? '—'}
                                  </button>
                                </td>
                              );
                            })}
                        </>
                      ) : (
                        sheet.valueFields.map((vf) => {
                          const tot = row.totals[vf.id];
                          return (
                            <td
                              key={vf.id}
                              className={`px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                                isParent ? 'font-semibold' : ''
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setDrillDown({
                                    title: `${sheet.title} · ${row.path.join(' / ')}`,
                                    columns: ds.columns,
                                    rows: tot?.rows ?? row.sourceRows,
                                  })
                                }
                                title="Ver registros incluidos"
                                className="hover:text-blue-700 hover:underline cursor-pointer"
                              >
                                {tot?.display ?? '—'}
                              </button>
                            </td>
                          );
                        })
                      )}
                    </tr>
                  );
                })}
              </tbody>

              {sheet.showColTotals && (
                <tfoot>
                  <tr className="border-t-2 border-slate-300 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800 font-semibold text-slate-900 dark:text-white">
                    <td className="px-4 py-2.5 whitespace-nowrap">Total general</td>
                    {result.hasColSplit ? (
                      <>
                        {result.colKeys.map((ck) =>
                          sheet.valueFields.map((vf) => (
                            <td
                              key={`gt_${ck}_${vf.id}`}
                              className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap"
                            >
                              {result.grandTotalsByCol[`${ck}:::${vf.id}`]?.display ?? '—'}
                            </td>
                          ))
                        )}
                        {sheet.showRowTotals &&
                          sheet.valueFields.map((vf) => (
                            <td
                              key={`gt_all_${vf.id}`}
                              className="px-4 py-2.5 text-right font-mono tabular-nums bg-slate-200/60 dark:bg-slate-700/60 whitespace-nowrap"
                            >
                              {result.grandTotalsOverall[vf.id]?.display ?? '—'}
                            </td>
                          ))}
                      </>
                    ) : (
                      sheet.valueFields.map((vf) => (
                        <td
                          key={`gt_${vf.id}`}
                          className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap"
                        >
                          {result.grandTotalsOverall[vf.id]?.display ?? '—'}
                        </td>
                      ))
                    )}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>
    );
  }

  const activeDs = activeSheet ? datasetsBySheet[activeSheet.id] : undefined;
  const activeResult = activeSheet ? computedBySheet[activeSheet.id] : undefined;

  return (
    <div className="space-y-6">
      {/* Encabezado principal */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 print:hidden">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-blue-700 dark:text-blue-400 shrink-0" />
            <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
              Reportes Avanzados y Tablas Dinámicas
            </h1>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Resume una o varias tablas dinámicas estilo Excel, genera gráficos y guarda tus
            configuraciones para reutilizarlas.
          </p>
          {activeSavedReportId !== null && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-900 dark:text-white">
                <Bookmark className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>{activeSavedReportName}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  hasUnsavedChanges
                    ? 'text-amber-700 dark:text-amber-400 font-medium'
                    : 'text-emerald-700 dark:text-emerald-400'
                }
              >
                {hasUnsavedChanges ? 'Cambios sin guardar' : 'Configuración guardada'}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={handleNewBlankReport}
                className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Nuevo reporte
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('single')}
              className={`h-8 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'single'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              Diseñar tabla activa
            </button>
            <button
              type="button"
              onClick={() => setViewMode('all')}
              className={`h-8 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'all'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              Ver todas ({sheets.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowSavedReportsPanel((prev) => !prev);
              if (!showSavedReportsPanel) loadSavedReports();
            }}
            className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              showSavedReportsPanel
                ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span className="tabular-nums">Guardados ({savedReports.length})</span>
          </button>

          <button
            type="button"
            onClick={handleSaveCurrentReport}
            disabled={sheets.length === 0 || savingReport}
            className="h-9 px-3.5 rounded-lg border border-emerald-600/30 bg-emerald-50 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {savingReport
                ? 'Guardando...'
                : activeSavedReportId !== null
                  ? 'Guardar cambios'
                  : 'Guardar reporte'}
            </span>
          </button>

          {activeSavedReportId !== null && (
            <button
              type="button"
              onClick={() => openCreateSaveModal('saveAs')}
              disabled={sheets.length === 0 || savingReport}
              className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <span>Guardar como...</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleAddSheet}
            disabled={schemaTables.length === 0}
            className="h-9 px-3.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Nueva tabla dinámica</span>
          </button>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loadingSchema}
            className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSchema ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            type="button"
            onClick={handleExportActiveCsv}
            disabled={!activeSheet}
            className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimir / PDF</span>
          </button>
        </div>
      </div>

      {/* Panel contraíble de Reportes Guardados */}
      {showSavedReportsPanel && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden print:hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bookmark className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Configuraciones de reportes guardadas
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                · {savedReports.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleNewBlankReport}
                className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Nuevo reporte en blanco
              </button>
              <button
                type="button"
                onClick={() => setShowSavedReportsPanel(false)}
                aria-label="Cerrar panel de reportes guardados"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {loadingSavedReports ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              Cargando reportes guardados...
            </div>
          ) : savedReports.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                Aún no tienes reportes guardados.
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Configura tus tablas dinámicas, filtros y gráficos y pulsa «Guardar reporte» para
                conservarlos.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
              {savedReports.map((rep) => {
                const isOpen = rep.id === activeSavedReportId;
                const sheetsCount = Array.isArray(rep.config?.sheets) ? rep.config.sheets.length : 0;
                const tablesList = Array.from(
                  new Set(
                    (rep.config?.sheets ?? []).flatMap((s) =>
                      Array.isArray(s.tables) ? s.tables : []
                    )
                  )
                );
                const formattedDate = rep.updated_at
                  ? new Date(rep.updated_at.replace(' ', 'T') + (rep.updated_at.includes('T') ? '' : 'Z')).toLocaleDateString(
                      'es-ES',
                      { day: '2-digit', month: 'short', year: 'numeric' }
                    )
                  : '';

                return (
                  <div
                    key={rep.id}
                    className={`px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition-colors ${
                      isOpen
                        ? 'bg-blue-50/50 dark:bg-blue-950/20'
                        : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {rep.name}
                        </span>
                        {isOpen && (
                          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">
                            · Abierto
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="tabular-nums">
                          {sheetsCount} {sheetsCount === 1 ? 'tabla dinámica' : 'tablas dinámicas'}
                        </span>
                        {tablesList.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono truncate max-w-xs">
                              {tablesList.join(', ')}
                            </span>
                          </>
                        )}
                        {formattedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">Actualizado: {formattedDate}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleLoadSavedReport(rep)}
                        className="h-8 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Abrir</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openRenameModal(rep)}
                        title="Renombrar reporte"
                        className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Renombrar</span>
                      </button>
                      <button
                        type="button"
                        disabled={deletingSavedId === rep.id}
                        onClick={() => handleDeleteSavedReport(rep)}
                        title="Eliminar reporte guardado"
                        aria-label={`Eliminar reporte ${rep.name}`}
                        className="h-8 w-8 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 text-slate-500 hover:text-red-600 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {reportNotice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-3 print:hidden"
        >
          <span>{reportNotice}</span>
          <button
            type="button"
            onClick={() => setReportNotice(null)}
            aria-label="Cerrar aviso"
            className="text-emerald-700 dark:text-emerald-300 hover:opacity-75 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {(schemaError || reportActionError) && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-200 flex items-center justify-between gap-3 print:hidden"
        >
          <span>{reportActionError || schemaError}</span>
          {reportActionError && (
            <button
              type="button"
              onClick={() => setReportActionError(null)}
              aria-label="Cerrar error"
              className="text-red-700 dark:text-red-300 hover:opacity-75 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Barra de hojas de tablas dinámicas (estilo libros de Excel) */}
      {sheets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {sheets.map((s, idx) => {
            const isActive = s.id === activeSheet?.id && viewMode === 'single';
            return (
              <div
                key={s.id}
                className={`inline-flex items-center rounded-lg border transition-colors ${
                  isActive
                    ? 'border-blue-600 bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:bg-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActiveSheetId(s.id);
                    setViewMode('single');
                    setOpenFilterField(null);
                  }}
                  className="h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Table2 className="w-3.5 h-3.5 opacity-75" />
                  <span>
                    {idx + 1}. {s.title}
                  </span>
                </button>
                {sheets.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveSheet(s.id)}
                    title="Eliminar hoja dinámica"
                    aria-label={`Eliminar ${s.title}`}
                    className="pr-2 pl-0.5 text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {schemaTables.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center">
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            No hay tablas disponibles para analizar.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Crea al menos una tabla en el módulo de Base de Datos para construir reportes dinámicos.
          </p>
        </div>
      ) : viewMode === 'all' ? (
        /* Vista consolidada de todas las tablas dinámicas */
        <div className="space-y-6">
          {sheets.map((sheet) => renderPivotTableCard(sheet, false))}
        </div>
      ) : (
        activeSheet && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Panel lateral estilo Excel (Origen + 4 áreas de campos) */}
            <div className="lg:col-span-4 space-y-5 print:hidden">
              {/* 1. Origen de datos */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Database className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                    <span>1. Tablas de origen</span>
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {activeSheet.tables.length} selec.
                  </span>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {schemaTables.map((t) => {
                    const checked = activeSheet.tables.includes(t.name);
                    return (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() => handleToggleTableInSheet(activeSheet, t.name)}
                        className={`w-full px-3 py-2 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          checked
                            ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200 font-medium'
                            : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                              checked
                                ? 'bg-blue-700 border-blue-700 text-white'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <span className="font-mono text-xs truncate">{t.name}</span>
                        </span>
                        <span className="text-xs text-slate-500 tabular-nums shrink-0">
                          {t.rowCount}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {activeSheet.tables.length > 1 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Cómo combinar las tablas
                      </label>
                      <select
                        value={activeSheet.mode}
                        onChange={(e) =>
                          updateSheet(activeSheet.id, (prev) => ({
                            ...prev,
                            mode: e.target.value as 'union' | 'join',
                          }))
                        }
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                      >
                        <option value="union">Unión consolidada (apilar registros)</option>
                        <option value="join">Combinación relacional (JOIN por clave)</option>
                      </select>
                    </div>

                    {activeSheet.mode === 'join' && (
                      <div className="space-y-2.5">
                        <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                          Relación desde tabla base ({activeSheet.tables[0]}):
                        </span>
                        {activeSheet.joins.map((j, jIdx) => {
                          const leftMeta = schemaTables.find((t) => t.name === j.leftTable);
                          const rightMeta = schemaTables.find((t) => t.name === j.table);
                          return (
                            <div
                              key={j.table}
                              className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                                  {j.table}
                                </span>
                                <select
                                  value={j.joinKind}
                                  onChange={(e) =>
                                    updateSheet(activeSheet.id, (prev) => ({
                                      ...prev,
                                      joins: prev.joins.map((item, idx) =>
                                        idx === jIdx
                                          ? {
                                              ...item,
                                              joinKind: e.target.value as 'left' | 'inner',
                                            }
                                          : item
                                      ),
                                    }))
                                  }
                                  className="h-7 px-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs"
                                >
                                  <option value="left">LEFT JOIN</option>
                                  <option value="inner">INNER JOIN</option>
                                </select>
                              </div>
                              <div className="grid grid-cols-2 gap-1.5">
                                <select
                                  value={j.leftColumn}
                                  onChange={(e) =>
                                    updateSheet(activeSheet.id, (prev) => ({
                                      ...prev,
                                      joins: prev.joins.map((item, idx) =>
                                        idx === jIdx
                                          ? { ...item, leftColumn: e.target.value }
                                          : item
                                      ),
                                    }))
                                  }
                                  className="h-7 px-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 font-mono text-[11px]"
                                >
                                  {(leftMeta?.columns ?? []).map((c) => (
                                    <option key={c.name} value={c.name}>
                                      {j.leftTable}.{c.name}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={j.rightColumn}
                                  onChange={(e) =>
                                    updateSheet(activeSheet.id, (prev) => ({
                                      ...prev,
                                      joins: prev.joins.map((item, idx) =>
                                        idx === jIdx
                                          ? { ...item, rightColumn: e.target.value }
                                          : item
                                      ),
                                    }))
                                  }
                                  className="h-7 px-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 font-mono text-[11px]"
                                >
                                  {(rightMeta?.columns ?? []).map((c) => (
                                    <option key={c.name} value={c.name}>
                                      {j.table}.{c.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Campos de Tabla Dinámica (Filas, Columnas, Valores, Filtros) */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                  <span>2. Campos de tabla dinámica</span>
                </h3>

                {/* Filas (múltiples niveles) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Filas (niveles de agrupación)
                    </span>
                    <span className="text-xs text-slate-400 tabular-nums">
                      {activeSheet.rowFields.length}/3
                    </span>
                  </div>

                  {activeSheet.rowFields.map((rf, idx) => (
                    <div key={`${rf}_${idx}`} className="flex items-center gap-1.5">
                      <select
                        value={rf}
                        onChange={(e) =>
                          updateSheet(activeSheet.id, (prev) => ({
                            ...prev,
                            rowFields: prev.rowFields.map((item, i) =>
                              i === idx ? e.target.value : item
                            ),
                          }))
                        }
                        className="flex-1 h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                      >
                        {(activeDs?.columns ?? []).map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.isCalculated ? `fx · ${c.label}` : c.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() =>
                          updateSheet(activeSheet.id, (prev) => {
                            const next = [...prev.rowFields];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            return { ...prev, rowFields: next };
                          })
                        }
                        title="Subir nivel"
                        className="h-8 w-7 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === activeSheet.rowFields.length - 1}
                        onClick={() =>
                          updateSheet(activeSheet.id, (prev) => {
                            const next = [...prev.rowFields];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            return { ...prev, rowFields: next };
                          })
                        }
                        title="Bajar nivel"
                        className="h-8 w-7 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSheet(activeSheet.id, (prev) => ({
                            ...prev,
                            rowFields: prev.rowFields.filter((_, i) => i !== idx),
                          }))
                        }
                        title="Quitar nivel de fila"
                        className="h-8 w-7 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}

                  {activeSheet.rowFields.length < 3 && (activeDs?.columns.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const unused =
                          activeDs?.columns.find((c) => !activeSheet.rowFields.includes(c.key)) ??
                          activeDs?.columns[0];
                        if (!unused) return;
                        updateSheet(activeSheet.id, (prev) => ({
                          ...prev,
                          rowFields: [...prev.rowFields, unused.key],
                        }));
                      }}
                      className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Añadir subnivel de fila</span>
                    </button>
                  )}
                </div>

                {/* Columnas (matriz cruzada) */}
                <div className="space-y-1.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Columnas (cruce horizontal opcional)
                  </label>
                  <select
                    value={activeSheet.colField}
                    onChange={(e) =>
                      updateSheet(activeSheet.id, (prev) => ({
                        ...prev,
                        colField: e.target.value,
                      }))
                    }
                    className="w-full h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="">(Sin cruce de columnas)</option>
                    {(activeDs?.columns ?? []).map((c) => (
                      <option key={`col_${c.key}`} value={c.key}>
                        {c.isCalculated ? `fx · ${c.label}` : c.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Valores (métricas múltiples) */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Valores (métricas calculadas)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const defaultField =
                          activeDs?.columns.find((c) => isNumericColType(c.type))?.key ??
                          activeDs?.columns[0]?.key ??
                          'id';
                        updateSheet(activeSheet.id, (prev) => ({
                          ...prev,
                          valueFields: [
                            ...prev.valueFields,
                            {
                              id: makeId('val'),
                              field: defaultField,
                              agg: isNumericColType(
                                activeDs?.columns.find((c) => c.key === defaultField)?.type ?? ''
                              )
                                ? 'sum'
                                : 'count',
                              showAs: 'normal',
                            },
                          ],
                        }));
                      }}
                      className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Añadir valor</span>
                    </button>
                  </div>

                  {activeSheet.valueFields.map((vf) => (
                    <div
                      key={vf.id}
                      className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2"
                    >
                      <div className="flex items-center gap-1.5">
                        <select
                          value={vf.agg}
                          onChange={(e) =>
                            updateSheet(activeSheet.id, (prev) => ({
                              ...prev,
                              valueFields: prev.valueFields.map((item) =>
                                item.id === vf.id
                                  ? { ...item, agg: e.target.value as PivotAggregation }
                                  : item
                              ),
                            }))
                          }
                          className="h-8 px-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100"
                        >
                          {Object.entries(AGGREGATION_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>

                        <select
                          value={vf.field}
                          disabled={vf.agg === 'count'}
                          onChange={(e) =>
                            updateSheet(activeSheet.id, (prev) => ({
                              ...prev,
                              valueFields: prev.valueFields.map((item) =>
                                item.id === vf.id ? { ...item, field: e.target.value } : item
                              ),
                            }))
                          }
                          className="flex-1 h-8 px-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
                        >
                          {(activeDs?.columns ?? []).map((c) => (
                            <option key={`vf_${c.key}`} value={c.key}>
                              {c.isCalculated ? `fx · ${c.label}` : c.label}
                            </option>
                          ))}
                        </select>

                        {activeSheet.valueFields.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateSheet(activeSheet.id, (prev) => ({
                                ...prev,
                                valueFields: prev.valueFields.filter((item) => item.id !== vf.id),
                              }))
                            }
                            aria-label="Quitar valor"
                            className="h-8 w-7 flex items-center justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-500 dark:text-slate-400">Mostrar como:</span>
                        <select
                          value={vf.showAs}
                          onChange={(e) =>
                            updateSheet(activeSheet.id, (prev) => ({
                              ...prev,
                              valueFields: prev.valueFields.map((item) =>
                                item.id === vf.id
                                  ? { ...item, showAs: e.target.value as PivotShowAs }
                                  : item
                              ),
                            }))
                          }
                          className="h-7 px-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {Object.entries(SHOW_AS_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Filtros de informe (estilo Excel) */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <Filter className="w-3.5 h-3.5 text-slate-500" />
                      <span>Filtros de informe</span>
                    </span>
                    {(activeDs?.columns.length ?? 0) > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          const field = e.target.value;
                          if (!field) return;
                          if (!activeSheet.filters.some((f) => f.field === field)) {
                            updateSheet(activeSheet.id, (prev) => ({
                              ...prev,
                              filters: [...prev.filters, { field, selectedValues: [] }],
                            }));
                          }
                          setOpenFilterField(field);
                        }}
                        className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-blue-700 dark:text-blue-400 font-medium"
                      >
                        <option value="">+ Añadir filtro</option>
                        {(activeDs?.columns ?? [])
                          .filter((c) => !activeSheet.filters.some((f) => f.field === c.key))
                          .map((c) => (
                            <option key={`flt_${c.key}`} value={c.key}>
                              {c.isCalculated ? `fx · ${c.label}` : c.label}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>

                  {activeSheet.filters.map((f: PivotFilterRule) => {
                    const allVals = activeResult?.distinctValuesByField[f.field] ?? [];
                    const isOpen = openFilterField === f.field;
                    const label =
                      activeDs?.columns.find((c) => c.key === f.field)?.label ?? f.field;
                    return (
                      <div
                        key={f.field}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => setOpenFilterField(isOpen ? null : f.field)}
                            className="flex-1 text-left font-medium text-slate-800 dark:text-slate-200 flex items-center justify-between cursor-pointer"
                          >
                            <span className="truncate">{label}</span>
                            <span className="text-slate-500 ml-2 shrink-0">
                              {f.selectedValues.length === 0
                                ? `Todos (${allVals.length})`
                                : `${f.selectedValues.length} selec.`}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateSheet(activeSheet.id, (prev) => ({
                                ...prev,
                                filters: prev.filters.filter((item) => item.field !== f.field),
                              }))
                            }
                            aria-label={`Quitar filtro ${label}`}
                            className="text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {isOpen && (
                          <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  updateSheet(activeSheet.id, (prev) => ({
                                    ...prev,
                                    filters: prev.filters.map((item) =>
                                      item.field === f.field
                                        ? { ...item, selectedValues: [] }
                                        : item
                                    ),
                                  }))
                                }
                                className="text-blue-700 hover:underline cursor-pointer"
                              >
                                Mostrar todos
                              </button>
                              <span className="text-slate-400">{allVals.length} valores</span>
                            </div>
                            <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                              {allVals.map((val) => {
                                const isChecked =
                                  f.selectedValues.length === 0 ||
                                  f.selectedValues.includes(val);
                                return (
                                  <label
                                    key={val}
                                    className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() => {
                                        updateSheet(activeSheet.id, (prev) => ({
                                          ...prev,
                                          filters: prev.filters.map((item) => {
                                            if (item.field !== f.field) return item;
                                            const base =
                                              item.selectedValues.length === 0
                                                ? allVals
                                                : item.selectedValues;
                                            const next = base.includes(val)
                                              ? base.filter((v) => v !== val)
                                              : [...base, val];
                                            return {
                                              ...item,
                                              selectedValues:
                                                next.length === allVals.length ? [] : next,
                                            };
                                          }),
                                        }));
                                      }}
                                      className="rounded border-slate-300 text-blue-700"
                                    />
                                    <span className="truncate">{val}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Opciones de totales y límite */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                    <span>Opciones de resumen</span>
                  </div>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeSheet.showColTotals}
                      onChange={(e) =>
                        updateSheet(activeSheet.id, (prev) => ({
                          ...prev,
                          showColTotals: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 text-blue-700"
                    />
                    <span>Mostrar fila Total general</span>
                  </label>
                  {activeSheet.colField && (
                    <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeSheet.showRowTotals}
                        onChange={(e) =>
                          updateSheet(activeSheet.id, (prev) => ({
                            ...prev,
                            showRowTotals: e.target.checked,
                          }))
                        }
                        className="rounded border-slate-300 text-blue-700"
                      />
                      <span>Mostrar columna Total general</span>
                    </label>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-slate-600 dark:text-slate-400">Límite de grupos:</span>
                    <select
                      value={activeSheet.topLimit}
                      onChange={(e) =>
                        updateSheet(activeSheet.id, (prev) => ({
                          ...prev,
                          topLimit: Number(e.target.value),
                        }))
                      }
                      className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                    >
                      <option value={0}>Todos</option>
                      <option value={10}>Top 10</option>
                      <option value={25}>Top 25</option>
                      <option value={50}>Top 50</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            {/* Área principal de vista previa de tabla dinámica */}
            <div className="lg:col-span-8 space-y-6">
              {renderPivotTableCard(activeSheet, true)}
            </div>
          </div>
        )
      )}

      {/* Modal Drill-down estilo Excel (registros subyacentes) */}
      {drillDown && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <div className="w-full max-w-4xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  Detalle de registros: {drillDown.title}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {drillDown.rows.length} registro(s) incluidos en esta celda
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrillDown(null)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                    {drillDown.columns.map((c) => (
                      <th
                        key={c.key}
                        className={`px-4 py-2.5 font-semibold whitespace-nowrap ${
                          c.isCalculated ? 'text-emerald-800 dark:text-emerald-300' : ''
                        }`}
                      >
                        {c.isCalculated ? `fx · ${c.label}` : c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
                  {drillDown.rows.slice(0, 250).map((r, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      {drillDown.columns.map((c) => (
                        <td
                          key={c.key}
                          className="px-4 py-2 whitespace-nowrap max-w-[220px] truncate tabular-nums"
                          title={formatCellKey(r[c.key])}
                        >
                          {r[c.key] === null || r[c.key] === undefined || r[c.key] === '' ? (
                            <span className="text-slate-400 italic">NULL</span>
                          ) : (
                            String(r[c.key])
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-6 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
              <span>
                {drillDown.rows.length > 250
                  ? 'Mostrando los primeros 250 registros.'
                  : 'Lista completa del segmento.'}
              </span>
              <button
                type="button"
                onClick={() => setDrillDown(null)}
                className="h-8 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal Guardar / Renombrar configuración de reporte */}
      {showSaveReportModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleSubmitSaveModal}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                {saveModalMode === 'rename'
                  ? 'Renombrar reporte guardado'
                  : saveModalMode === 'saveAs'
                    ? 'Guardar configuración como nueva'
                    : 'Guardar configuración de reporte'}
              </h3>
              <button
                type="button"
                onClick={() => setShowSaveReportModal(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3">
              {reportActionError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200"
                >
                  {reportActionError}
                </div>
              )}
              <div>
                <label
                  htmlFor="saved-report-name-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Nombre del reporte
                </label>
                <input
                  id="saved-report-name-input"
                  type="text"
                  autoFocus
                  required
                  minLength={2}
                  maxLength={100}
                  value={saveReportNameInput}
                  onChange={(e) => setSaveReportNameInput(e.target.value)}
                  placeholder="Ej. Ventas mensuales por categoría"
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
              {saveModalMode !== 'rename' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Se guardarán {sheets.length}{' '}
                  {sheets.length === 1 ? 'tabla dinámica' : 'tablas dinámicas'}, sus filtros,
                  métricas calculadas y ajustes de gráficos.
                </p>
              )}
            </div>
            <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSaveReportModal(false)}
                className="h-9 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingReport}
                className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {savingReport
                  ? 'Guardando...'
                  : saveModalMode === 'rename'
                    ? 'Guardar nombre'
                    : 'Guardar reporte'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
