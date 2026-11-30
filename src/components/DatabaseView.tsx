import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calculator,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Columns3,
  Database,
  DatabaseBackup,
  Download,
  FileSpreadsheet,
  Filter,
  Pencil,
  Play,
  Plus,
  Search,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  CellFormulaMode,
  EXCEL_FUNCTION_SNIPPETS,
  FormulaFormat,
  SUMMARY_OP_LABELS,
  SummaryOp,
  TableCalculatedColumn,
  colIndexToLetter,
  computeColumnSummary,
  evaluateExcelFormula,
  extractReferencedCells,
  formatCellCoord,
  formatFormulaResult,
} from '../lib/excelFormula';
import { AuthUser, TableMeta } from '../types';
import { SqlBackupPanel } from './SqlBackupPanel';

interface DatabaseViewProps {
  token: string;
  user: AuthUser;
  openCreateTableInitially?: boolean;
  onCreateTableModalConsumed?: () => void;
  openBackupInitially?: boolean;
  onBackupTabConsumed?: () => void;
}

interface ColumnDraft {
  name: string;
  type: 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';
  required: boolean;
  unique: boolean;
}

interface EditColumnDraft extends ColumnDraft {
  originalName?: string;
}

type NumericFilterOp = 'between' | 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';

interface ColumnFilterState {
  searchText?: string;
  selectedValues?: string[];
  numOp?: NumericFilterOp;
  numMin?: string;
  numMax?: string;
}

const NULL_VALUE_KEY = '__NULL__';

function isColumnFilterActive(f: ColumnFilterState | undefined): boolean {
  if (!f) return false;
  return Boolean(
    (f.searchText && f.searchText.trim() !== '') ||
      f.selectedValues !== undefined ||
      (f.numMin !== undefined && f.numMin.trim() !== '') ||
      (f.numMax !== undefined && f.numMax.trim() !== '')
  );
}

function formatFilterBadgeSummary(colName: string, f: ColumnFilterState): string {
  const parts: string[] = [];
  if (f.numMin?.trim() || f.numMax?.trim()) {
    const op = f.numOp ?? 'between';
    const min = f.numMin?.trim() ?? '';
    const max = f.numMax?.trim() ?? '';
    if (op === 'between') {
      if (min && max) parts.push(`${min}–${max}`);
      else if (min) parts.push(`≥ ${min}`);
      else if (max) parts.push(`≤ ${max}`);
    } else if (min) {
      const sym =
        op === 'gt' ? '>' : op === 'gte' ? '≥' : op === 'lt' ? '<' : op === 'lte' ? '≤' : op === 'eq' ? '=' : '≠';
      parts.push(`${sym} ${min}`);
    }
  }
  if (f.searchText?.trim()) {
    parts.push(`"${f.searchText.trim()}"`);
  }
  if (f.selectedValues !== undefined) {
    parts.push(`${f.selectedValues.length} sel.`);
  }
  return `${colName}: ${parts.join(' · ')}`;
}

const TABLE_PRESETS: Record<
  string,
  { tableName: string; columns: ColumnDraft[] }
> = {
  empleados: {
    tableName: 'empleados',
    columns: [
      { name: 'nombre_completo', type: 'TEXT', required: true, unique: false },
      { name: 'correo', type: 'TEXT', required: true, unique: true },
      { name: 'departamento', type: 'TEXT', required: true, unique: false },
      { name: 'salario_eur', type: 'REAL', required: false, unique: false },
      { name: 'fecha_alta', type: 'DATETIME', required: false, unique: false },
    ],
  },
  facturas: {
    tableName: 'facturas',
    columns: [
      { name: 'numero_factura', type: 'TEXT', required: true, unique: true },
      { name: 'cliente', type: 'TEXT', required: true, unique: false },
      { name: 'importe_eur', type: 'REAL', required: true, unique: false },
      { name: 'pagada', type: 'BOOLEAN', required: true, unique: false },
      { name: 'fecha_emision', type: 'DATETIME', required: true, unique: false },
    ],
  },
  inventario: {
    tableName: 'inventario_almacen',
    columns: [
      { name: 'codigo_lote', type: 'TEXT', required: true, unique: true },
      { name: 'articulo', type: 'TEXT', required: true, unique: false },
      { name: 'cantidad', type: 'INTEGER', required: true, unique: false },
      { name: 'ubicacion', type: 'TEXT', required: false, unique: false },
    ],
  },
  tareas: {
    tableName: 'tareas_equipo',
    columns: [
      { name: 'titulo', type: 'TEXT', required: true, unique: false },
      { name: 'responsable', type: 'TEXT', required: true, unique: false },
      { name: 'prioridad', type: 'TEXT', required: true, unique: false },
      { name: 'completada', type: 'BOOLEAN', required: true, unique: false },
    ],
  },
};

function sanitizeIdentifier(raw: string, fallback: string): string {
  const expanded = raw
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/%/g, ' pct ')
    .replace(/€/g, ' eur ')
    .replace(/\$/g, ' usd ')
    .replace(/°|º/g, 'o')
    .replace(/ª/g, 'a')
    .replace(/№/g, 'no')
    .replace(/ß/g, 'ss')
    .replace(/æ/gi, 'ae')
    .replace(/œ/gi, 'oe')
    .replace(/ø/gi, 'o')
    .replace(/&/g, ' y ');
  const cleaned = expanded
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `col_${cleaned}` : cleaned.slice(0, 50);
}

function decodeCsvBuffer(buffer: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buffer);
  let text = '';
  let encoding = 'UTF-8';

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = new TextDecoder('utf-8').decode(bytes.subarray(3));
    encoding = 'UTF-8 (BOM)';
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
    encoding = 'UTF-16 LE';
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
    encoding = 'UTF-16 BE';
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      encoding = 'UTF-8';
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
      encoding = 'Windows-1252 / ISO-8859-1';
    }
  }

  return {
    text: text.replace(/^\uFEFF/, '').replace(/\0/g, ''),
    encoding,
  };
}

function detectCsvDelimiter(rawCsv: string): ',' | ';' | '\t' | '|' {
  const candidates: (',' | ';' | '\t' | '|')[] = [';', ',', '\t', '|'];
  const counts: Record<string, number> = { ';': 0, ',': 0, '\t': 0, '|': 0 };
  let inQuotes = false;

  for (let i = 0; i < rawCsv.length; i++) {
    const ch = rawCsv[i];
    if (ch === '"') {
      if (inQuotes && rawCsv[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (Object.values(counts).some((c) => c > 0)) {
        break;
      }
      continue;
    }
    if (!inQuotes && ch in counts) {
      counts[ch]++;
    }
  }

  let best: ',' | ';' | '\t' | '|' = ',';
  let bestCount = 0;
  for (const sep of candidates) {
    if (counts[sep] > bestCount) {
      best = sep;
      bestCount = counts[sep];
    }
  }
  return best;
}

function parseCsvRecords(rawCsv: string, delimiter: string): string[][] {
  const clean = rawCsv.replace(/^\uFEFF/, '').replace(/\0/g, '');
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        currentCell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
      if (ch === '\r' && clean[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell !== '')) {
        records.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((cell) => cell !== '')) {
    records.push(currentRow);
  }

  return records;
}

function parseCsvContent(rawCsv: string): {
  columns: ColumnDraft[];
  rows: Record<string, string | number | null>[];
  columnMappings: { original: string; mapped: string; type: ColumnDraft['type'] }[];
  delimiter: string;
} {
  const normalized = rawCsv.replace(/^\uFEFF/, '').replace(/\0/g, '').trim();
  if (!normalized) {
    return { columns: [], rows: [], columnMappings: [], delimiter: ',' };
  }

  const delimiter = detectCsvDelimiter(normalized);
  const records = parseCsvRecords(normalized, delimiter);
  if (records.length === 0) {
    return { columns: [], rows: [], columnMappings: [], delimiter };
  }

  const headersRaw = records[0];
  const usedNames = new Set<string>(['id']);
  const colNames = headersRaw.map((h, idx) => {
    let base = sanitizeIdentifier(h, `columna_${idx + 1}`);
    if (base === 'id') base = 'codigo_id';
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}_${suffix++}`;
    }
    usedNames.add(candidate);
    return candidate;
  });

  const dataRows = records.slice(1);
  const parsedRows: Record<string, string | number | null>[] = [];

  for (const cells of dataRows) {
    const obj: Record<string, string | number | null> = {};
    colNames.forEach((col, i) => {
      const val = cells[i] ?? '';
      obj[col] = val === '' ? null : val;
    });
    parsedRows.push(obj);
  }

  const columns: ColumnDraft[] = colNames.map((colName) => {
    const nonEmptyVals = parsedRows
      .map((r) => r[colName])
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '');

    let inferredType: ColumnDraft['type'] = 'TEXT';
    if (nonEmptyVals.length > 0) {
      if (nonEmptyVals.every((v) => /^-?\d+$/.test(v))) {
        inferredType = 'INTEGER';
      } else if (nonEmptyVals.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) {
        inferredType = 'REAL';
      }
    }

    if (inferredType === 'INTEGER' || inferredType === 'REAL') {
      for (const r of parsedRows) {
        const val = r[colName];
        if (typeof val === 'string' && val.trim() !== '') {
          r[colName] = inferredType === 'INTEGER' ? parseInt(val, 10) : parseFloat(val);
        }
      }
    }

    return {
      name: colName,
      type: inferredType,
      required: false,
      unique: false,
    };
  });

  const columnMappings = columns.map((col, idx) => ({
    original: headersRaw[idx] || col.name,
    mapped: col.name,
    type: col.type,
  }));

  return { columns, rows: parsedRows, columnMappings, delimiter };
}

export function DatabaseView({
  token,
  user,
  openCreateTableInitially,
  onCreateTableModalConsumed,
  openBackupInitially,
  onBackupTabConsumed,
}: DatabaseViewProps) {
  const canRead = user.permissions.includes('db.read');
  const canWrite = user.permissions.includes('db.write');
  const canSchema = user.permissions.includes('db.schema');
  const canSql = user.permissions.includes('db.sql');

  const [tables, setTables] = useState<TableMeta[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [subView, setSubView] = useState<'table' | 'sql' | 'backup'>('table');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [search, setSearch] = useState('');
  const [distinctValuesByCol, setDistinctValuesByCol] = useState<Record<string, string[]>>({});
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilterState>>({});
  const [openFilterCol, setOpenFilterCol] = useState<string | null>(null);
  const [showQuickFilters, setShowQuickFilters] = useState<boolean>(true);
  const [sortConfig, setSortConfig] = useState<{ colName: string; dir: 'asc' | 'desc' } | null>(null);
  const [loadingTables, setLoadingTables] = useState(true);
  const [loadingRows, setLoadingRows] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modal de fila (crear / editar)
  const [rowModalMode, setRowModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingRowId, setEditingRowId] = useState<number | null>(null);
  const [rowForm, setRowForm] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState(false);

  // Confirmación de borrado de fila o tabla
  const [deleteRowId, setDeleteRowId] = useState<number | null>(null);
  const [confirmDropTable, setConfirmDropTable] = useState<string | null>(null);
  const [multiSelectTablesMode, setMultiSelectTablesMode] = useState(false);
  const [selectedTableNames, setSelectedTableNames] = useState<string[]>([]);
  const [confirmBulkDropTables, setConfirmBulkDropTables] = useState<string[] | null>(null);
  const [bulkDroppingTables, setBulkDroppingTables] = useState(false);

  // Modal insertar tabla (visual / csv / sql)
  const [showCreateTable, setShowCreateTable] = useState(false);
  const [createTab, setCreateTab] = useState<'visual' | 'csv' | 'sql'>('visual');
  const [newTableName, setNewTableName] = useState('');
  const [newColumns, setNewColumns] = useState<ColumnDraft[]>([
    { name: 'nombre', type: 'TEXT', required: true, unique: false },
    { name: 'descripcion', type: 'TEXT', required: false, unique: false },
  ]);
  const [csvTableName, setCsvTableName] = useState('');
  const [csvEncoding, setCsvEncoding] = useState<string | null>(null);
  const [csvText, setCsvText] = useState(
    'código,descripción,categoría,precio_eur,stock\nHW-01,Servidor Rack 1U,Cómputo & Redes,1250.50,4\nSW-02,Licencia Anual PDO — Edición España,Software,180.00,25'
  );
  const [createSqlText, setCreateSqlText] = useState(
    'CREATE TABLE proveedores (\n  nombre VARCHAR(120) NOT NULL,\n  cif VARCHAR(30) UNIQUE,\n  correo VARCHAR(160) NOT NULL,\n  telefono VARCHAR(40),\n  activo BOOLEAN\n);'
  );
  const [creatingTable, setCreatingTable] = useState(false);

  // Modal añadir columna a tabla existente
  const [showAddColumn, setShowAddColumn] = useState(false);
  const [addColName, setAddColName] = useState('');
  const [addColType, setAddColType] = useState<ColumnDraft['type']>('TEXT');
  const [addingColumn, setAddingColumn] = useState(false);

  // Modal editar tabla existente
  const [showEditTable, setShowEditTable] = useState(false);
  const [editingTableTarget, setEditingTableTarget] = useState<TableMeta | null>(null);
  const [editTableName, setEditTableName] = useState('');
  const [editColumns, setEditColumns] = useState<EditColumnDraft[]>([]);
  const [savingTableEdit, setSavingTableEdit] = useState(false);
  const [editTableError, setEditTableError] = useState<string | null>(null);

  // Columnas calculadas estilo Excel y fila de totales
  const [calculatedCols, setCalculatedCols] = useState<TableCalculatedColumn[]>([]);
  const [showTotalsRow, setShowTotalsRow] = useState(true);
  const [columnSummaryOps, setColumnSummaryOps] = useState<Record<string, SummaryOp>>({});
  const [showFormulaBar, setShowFormulaBar] = useState(false);
  const [showFormulaFunctions, setShowFormulaFunctions] = useState(false);
  const [editingFormulaId, setEditingFormulaId] = useState<number | null>(null);
  const [formulaColName, setFormulaColName] = useState('');
  const [formulaExpr, setFormulaExpr] = useState('=');
  const [formulaFormat, setFormulaFormat] = useState<FormulaFormat>('number');
  const [formulaDecimals, setFormulaDecimals] = useState(2);
  const [formulaBaseRow, setFormulaBaseRow] = useState(1);
  const [formulaCellMode, setFormulaCellMode] = useState<CellFormulaMode>('relative');
  const [savingFormula, setSavingFormula] = useState(false);
  const [formulaBarError, setFormulaBarError] = useState<string | null>(null);
  const [lastClickedCell, setLastClickedCell] = useState<{ colIndex: number; rowIndex: number } | null>(null);
  const [rangeAnchorCell, setRangeAnchorCell] = useState<{ colIndex: number; rowIndex: number } | null>(null);
  const formulaInputRef = useRef<HTMLInputElement | null>(null);
  const lastActionWasCellClickRef = useRef(false);

  // Consola SQL
  const [sqlQuery, setSqlQuery] = useState('');
  const [sqlResult, setSqlResult] = useState<{
    columns: string[];
    rows: Record<string, unknown>[];
    rowCount: number;
    durationMs: number;
  } | null>(null);
  const [runningSql, setRunningSql] = useState(false);

  useEffect(() => {
    if (openCreateTableInitially && canSchema) {
      setShowCreateTable(true);
      onCreateTableModalConsumed?.();
    }
  }, [openCreateTableInitially, canSchema, onCreateTableModalConsumed]);

  useEffect(() => {
    if (openBackupInitially && canRead) {
      setSubView('backup');
      onBackupTabConsumed?.();
    }
  }, [openBackupInitially, canRead, onBackupTabConsumed]);

  async function loadTables(preferredTable?: string) {
    if (!canRead) return;
    setLoadingTables(true);
    setError(null);
    try {
      const data = await apiRequest<{ tables: TableMeta[] }>('/api/db/tables', { token });
      setTables(data.tables);
      const nextTable =
        preferredTable && data.tables.some((t) => t.name === preferredTable)
          ? preferredTable
          : selectedTable && data.tables.some((t) => t.name === selectedTable)
            ? selectedTable
            : data.tables[0]?.name ?? '';
      setSelectedTable(nextTable);
      if (nextTable) {
        setSqlQuery((prev) =>
          prev.trim() ? prev : `SELECT * FROM ${nextTable} ORDER BY id DESC LIMIT 25;`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al cargar el esquema.');
    } finally {
      setLoadingTables(false);
    }
  }

  async function loadDistinctValues(tableName: string) {
    if (!tableName || !canRead) return;
    try {
      const data = await apiRequest<{ table: string; valuesByColumn: Record<string, string[]> }>(
        `/api/db/tables/${encodeURIComponent(tableName)}/distinct`,
        { token }
      );
      setDistinctValuesByCol(data.valuesByColumn ?? {});
    } catch {
      setDistinctValuesByCol({});
    }
  }

  async function loadRows(tableName: string, searchText: string) {
    if (!tableName || !canRead) return;
    setLoadingRows(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (searchText.trim()) {
        params.set('search', searchText.trim());
      }
      const qs = params.toString();
      const query = qs ? `?${qs}` : '';
      const data = await apiRequest<{ table: TableMeta; rows: Record<string, unknown>[] }>(
        `/api/db/tables/${encodeURIComponent(tableName)}/rows${query}`,
        { token }
      );
      setRows(data.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al consultar registros.');
    } finally {
      setLoadingRows(false);
    }
  }

  async function loadCalculatedColumns(tableName: string) {
    if (!tableName || !canRead) {
      setCalculatedCols([]);
      return;
    }
    try {
      const data = await apiRequest<{ formulas: TableCalculatedColumn[] }>(
        `/api/db/tables/${encodeURIComponent(tableName)}/formulas`,
        { token }
      );
      setCalculatedCols(data.formulas ?? []);
    } catch {
      setCalculatedCols([]);
    }
  }

  useEffect(() => {
    loadTables();
  }, [token]);

  useEffect(() => {
    setColumnFilters({});
    setOpenFilterCol(null);
    setSortConfig(null);
    if (selectedTable && canRead) {
      loadDistinctValues(selectedTable);
      loadCalculatedColumns(selectedTable);
    } else {
      setDistinctValuesByCol({});
      setCalculatedCols([]);
    }
  }, [selectedTable, token]);

  useEffect(() => {
    if (selectedTable && subView === 'table') {
      const timer = setTimeout(() => {
        loadRows(selectedTable, search);
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [selectedTable, search, subView]);

  const activeTableMeta = tables.find((t) => t.name === selectedTable) ?? null;

  // Evaluar columnas calculadas estilo Excel sobre las filas visibles (con soporte de coordenadas de celdas)
  const evaluatedData = useMemo(() => {
    const realColNames = activeTableMeta ? activeTableMeta.columns.map((c) => c.name) : [];
    const mergedRows: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
    const calcResults: Record<string, { raw: unknown; display: string; error?: string }>[] =
      rows.map(() => ({}));

    for (let cIdx = 0; cIdx < calculatedCols.length; cIdx++) {
      const calc = calculatedCols[cIdx];
      const availableCols = [
        ...realColNames,
        ...calculatedCols.slice(0, cIdx).map((c) => c.column_name),
      ];
      const isEditingThis = showFormulaBar && editingFormulaId === calc.id;
      const activeFormula = isEditingThis ? formulaExpr : calc.formula;
      const activeFormat = isEditingThis ? formulaFormat : calc.format;
      const activeDecimals = isEditingThis ? formulaDecimals : calc.decimals;
      const activeBaseRow = isEditingThis ? formulaBaseRow : calc.base_row || 1;
      const activeCellMode: CellFormulaMode = isEditingThis
        ? formulaCellMode
        : calc.cell_mode === 'fixed'
          ? 'fixed'
          : 'relative';

      for (let i = 0; i < mergedRows.length; i++) {
        const res = evaluateExcelFormula(activeFormula, mergedRows[i], mergedRows, {
          gridColumns: availableCols,
          rowIndex: i + 1,
          baseRow: activeBaseRow,
          cellMode: activeCellMode,
        });
        if (res.error) {
          calcResults[i][calc.column_name] = { raw: null, display: res.error, error: res.error };
          mergedRows[i][calc.column_name] = null;
        } else {
          const display = formatFormulaResult(res.value, activeFormat, activeDecimals);
          calcResults[i][calc.column_name] = { raw: res.value, display };
          mergedRows[i][calc.column_name] = res.value;
        }
      }
    }

    const draftResults: { raw: unknown; display: string; error?: string }[] = [];
    if (showFormulaBar && editingFormulaId === null) {
      const allCols = [...realColNames, ...calculatedCols.map((c) => c.column_name)];
      const trimmed = formulaExpr.trim();
      for (let i = 0; i < mergedRows.length; i++) {
        if (!trimmed || trimmed === '=') {
          draftResults.push({ raw: null, display: '—' });
          continue;
        }
        const res = evaluateExcelFormula(formulaExpr, mergedRows[i], mergedRows, {
          gridColumns: allCols,
          rowIndex: i + 1,
          baseRow: formulaBaseRow,
          cellMode: formulaCellMode,
        });
        if (res.error) {
          draftResults.push({ raw: null, display: res.error, error: res.error });
        } else {
          draftResults.push({
            raw: res.value,
            display: formatFormulaResult(res.value, formulaFormat, formulaDecimals),
          });
        }
      }
    }

    return { mergedRows, calcResults, draftResults };
  }, [
    rows,
    calculatedCols,
    activeTableMeta,
    showFormulaBar,
    editingFormulaId,
    formulaExpr,
    formulaFormat,
    formulaDecimals,
    formulaBaseRow,
    formulaCellMode,
  ]);

  const editableGridColNames = useMemo(() => {
    if (!activeTableMeta) return [] as string[];
    const realNames = activeTableMeta.columns.map((c) => c.name);
    if (editingFormulaId !== null) {
      const idx = calculatedCols.findIndex((c) => c.id === editingFormulaId);
      return idx >= 0
        ? [...realNames, ...calculatedCols.slice(0, idx).map((c) => c.column_name)]
        : realNames;
    }
    return [...realNames, ...calculatedCols.map((c) => c.column_name)];
  }, [activeTableMeta, calculatedCols, editingFormulaId]);

  const highlightedCellsMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!showFormulaBar || rows.length === 0) return map;
    const targets = extractReferencedCells(
      formulaExpr,
      editableGridColNames,
      rows.length,
      formulaBaseRow,
      formulaCellMode,
      formulaBaseRow
    );
    for (const t of targets) {
      map.set(`${t.colIndex}:${t.rowIndex}`, t.colorIndex);
    }
    return map;
  }, [
    showFormulaBar,
    rows.length,
    formulaExpr,
    editableGridColNames,
    formulaBaseRow,
    formulaCellMode,
  ]);

  const filterableColumns = useMemo(() => {
    if (!activeTableMeta) return [];
    const real = activeTableMeta.columns.map((col, idx) => ({
      key: col.name,
      letter: colIndexToLetter(idx),
      label: col.name,
      isCalculated: false,
      isNumericType:
        col.pk ||
        col.type.toUpperCase().includes('INT') ||
        col.type.toUpperCase().includes('REAL') ||
        col.type.toUpperCase().includes('NUM') ||
        col.type.toUpperCase().includes('DEC') ||
        col.type.toUpperCase().includes('FLOAT') ||
        col.type.toUpperCase().includes('DOUBLE'),
    }));
    const calc = calculatedCols.map((c, idx) => ({
      key: c.column_name,
      letter: colIndexToLetter(activeTableMeta.columns.length + idx),
      label: c.column_name,
      isCalculated: true,
      isNumericType: c.format !== 'text',
    }));
    return [...real, ...calc];
  }, [activeTableMeta, calculatedCols]);

  const columnValueStats = useMemo(() => {
    const stats: Record<
      string,
      {
        uniqueEntries: { key: string; label: string; count: number }[];
        minNum: number | null;
        maxNum: number | null;
        hasNumericValues: boolean;
      }
    > = {};

    for (const col of filterableColumns) {
      const counts = new Map<string, { label: string; count: number }>();
      let minNum: number | null = null;
      let maxNum: number | null = null;
      let numCount = 0;

      for (let i = 0; i < rows.length; i++) {
        const rawVal = col.isCalculated
          ? evaluatedData.calcResults[i]?.[col.key]?.raw
          : rows[i][col.key];
        const displayVal = col.isCalculated
          ? evaluatedData.calcResults[i]?.[col.key]?.display
          : undefined;

        const isEmpty =
          rawVal === null || rawVal === undefined || String(rawVal).trim() === '';
        const key = isEmpty ? NULL_VALUE_KEY : String(rawVal);
        const label = isEmpty
          ? '(Vacío)'
          : col.isCalculated && displayVal && displayVal !== '—'
            ? `${displayVal}`
            : String(rawVal);

        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { label, count: 1 });
        }

        if (!isEmpty && typeof rawVal !== 'boolean') {
          const parsed = typeof rawVal === 'number' ? rawVal : Number(String(rawVal).trim());
          if (Number.isFinite(parsed)) {
            numCount += 1;
            if (minNum === null || parsed < minNum) minNum = parsed;
            if (maxNum === null || parsed > maxNum) maxNum = parsed;
          }
        }
      }

      // Include distinct server values if rows are filtered by global search
      if (!col.isCalculated && distinctValuesByCol[col.key]) {
        for (const dv of distinctValuesByCol[col.key]) {
          if (!counts.has(dv)) {
            counts.set(dv, { label: dv, count: 0 });
          }
        }
      }

      const uniqueEntries = Array.from(counts.entries())
        .map(([key, info]) => ({ key, label: info.label, count: info.count }))
        .sort((a, b) => {
          if (a.key === NULL_VALUE_KEY) return 1;
          if (b.key === NULL_VALUE_KEY) return -1;
          const na = Number(a.key);
          const nb = Number(b.key);
          if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
          return a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });
        });

      stats[col.key] = {
        uniqueEntries,
        minNum,
        maxNum,
        hasNumericValues: col.isNumericType || numCount > 0,
      };
    }

    return stats;
  }, [filterableColumns, rows, evaluatedData.calcResults, distinctValuesByCol]);

  const activeFilterEntries = useMemo(
    () => Object.entries(columnFilters).filter(([, f]) => isColumnFilterActive(f)),
    [columnFilters]
  );

  const visibleRowIndices = useMemo(() => {
    const indices: number[] = [];
    const calcColSet = new Set(calculatedCols.map((c) => c.column_name));

    for (let i = 0; i < rows.length; i++) {
      let matchesAll = true;
      for (const [colKey, filter] of activeFilterEntries) {
        const isCalc = calcColSet.has(colKey);
        const rawVal = isCalc
          ? evaluatedData.calcResults[i]?.[colKey]?.raw
          : rows[i][colKey];
        const displayVal = isCalc
          ? evaluatedData.calcResults[i]?.[colKey]?.display
          : undefined;
        const isEmpty =
          rawVal === null || rawVal === undefined || String(rawVal).trim() === '';
        const strKey = isEmpty ? NULL_VALUE_KEY : String(rawVal);

        // 1. Excel checklist filter
        if (filter.selectedValues !== undefined) {
          if (!filter.selectedValues.includes(strKey)) {
            matchesAll = false;
            break;
          }
        }

        // 2. Text search filter
        if (filter.searchText && filter.searchText.trim() !== '') {
          const needle = filter.searchText.trim().toLowerCase();
          const haystackRaw = isEmpty ? '' : String(rawVal).toLowerCase();
          const haystackDisp = displayVal ? displayVal.toLowerCase() : '';
          if (!haystackRaw.includes(needle) && !haystackDisp.includes(needle)) {
            matchesAll = false;
            break;
          }
        }

        // 3. Numeric range / operator filter
        const hasMin = filter.numMin !== undefined && filter.numMin.trim() !== '';
        const hasMax = filter.numMax !== undefined && filter.numMax.trim() !== '';
        if (hasMin || hasMax) {
          const numVal =
            isEmpty || typeof rawVal === 'boolean'
              ? NaN
              : typeof rawVal === 'number'
                ? rawVal
                : Number(String(rawVal).trim());
          if (!Number.isFinite(numVal)) {
            matchesAll = false;
            break;
          }
          const minParsed = hasMin ? Number(filter.numMin!.trim()) : NaN;
          const maxParsed = hasMax ? Number(filter.numMax!.trim()) : NaN;
          const op = filter.numOp ?? 'between';

          if (op === 'between') {
            if (hasMin && Number.isFinite(minParsed) && numVal < minParsed) {
              matchesAll = false;
              break;
            }
            if (hasMax && Number.isFinite(maxParsed) && numVal > maxParsed) {
              matchesAll = false;
              break;
            }
          } else if (hasMin && Number.isFinite(minParsed)) {
            if (op === 'gt' && !(numVal > minParsed)) {
              matchesAll = false;
              break;
            }
            if (op === 'gte' && !(numVal >= minParsed)) {
              matchesAll = false;
              break;
            }
            if (op === 'lt' && !(numVal < minParsed)) {
              matchesAll = false;
              break;
            }
            if (op === 'lte' && !(numVal <= minParsed)) {
              matchesAll = false;
              break;
            }
            if (op === 'eq' && numVal !== minParsed) {
              matchesAll = false;
              break;
            }
            if (op === 'neq' && numVal === minParsed) {
              matchesAll = false;
              break;
            }
          }
        }
      }

      if (matchesAll) {
        indices.push(i);
      }
    }

    if (sortConfig) {
      const isCalc = calcColSet.has(sortConfig.colName);
      indices.sort((ia, ib) => {
        const va = isCalc
          ? evaluatedData.calcResults[ia]?.[sortConfig.colName]?.raw
          : rows[ia][sortConfig.colName];
        const vb = isCalc
          ? evaluatedData.calcResults[ib]?.[sortConfig.colName]?.raw
          : rows[ib][sortConfig.colName];
        const emptyA = va === null || va === undefined || String(va).trim() === '';
        const emptyB = vb === null || vb === undefined || String(vb).trim() === '';
        if (emptyA && emptyB) return 0;
        if (emptyA) return 1;
        if (emptyB) return -1;

        const na = typeof va === 'number' ? va : Number(String(va).trim());
        const nb = typeof vb === 'number' ? vb : Number(String(vb).trim());
        let cmp = 0;
        if (typeof va !== 'boolean' && typeof vb !== 'boolean' && Number.isFinite(na) && Number.isFinite(nb)) {
          cmp = na - nb;
        } else {
          cmp = String(va).localeCompare(String(vb), 'es', { sensitivity: 'base' });
        }
        return sortConfig.dir === 'asc' ? cmp : -cmp;
      });
    }

    return indices;
  }, [rows, calculatedCols, evaluatedData.calcResults, activeFilterEntries, sortConfig]);

  function updateColumnFilter(colKey: string, patch: Partial<ColumnFilterState>) {
    setColumnFilters((prev) => {
      const current = prev[colKey] ?? {};
      const next: ColumnFilterState = { ...current, ...patch };
      if (!isColumnFilterActive(next)) {
        const copy = { ...prev };
        delete copy[colKey];
        return copy;
      }
      return { ...prev, [colKey]: next };
    });
  }

  function clearColumnFilter(colKey: string) {
    setColumnFilters((prev) => {
      if (!(colKey in prev)) return prev;
      const copy = { ...prev };
      delete copy[colKey];
      return copy;
    });
  }

  function clearAllFilters() {
    setColumnFilters({});
    setSortConfig(null);
    setOpenFilterCol(null);
    setSearch('');
  }

  function getColumnSummaryOp(colKey: string, isCalcNumeric = false, isRealNumeric = false, isPk = false): SummaryOp {
    if (Object.prototype.hasOwnProperty.call(columnSummaryOps, colKey)) {
      return columnSummaryOps[colKey];
    }
    if (isPk) return 'counta';
    if (isCalcNumeric || isRealNumeric) return 'sum';
    return 'none';
  }

  function openNewFormulaBar() {
    if (!activeTableMeta) return;
    setEditingFormulaId(null);
    setFormulaColName('');
    setFormulaExpr('=');
    setFormulaFormat('number');
    setFormulaDecimals(2);
    setFormulaBaseRow(1);
    setFormulaCellMode('relative');
    setFormulaBarError(null);
    setLastClickedCell(null);
    setRangeAnchorCell(null);
    lastActionWasCellClickRef.current = false;
    setShowFormulaBar(true);
    setTimeout(() => formulaInputRef.current?.focus(), 30);
  }

  function openEditFormulaBar(calc: TableCalculatedColumn) {
    setEditingFormulaId(calc.id);
    setFormulaColName(calc.column_name);
    setFormulaExpr(calc.formula);
    setFormulaFormat(calc.format);
    setFormulaDecimals(calc.decimals);
    setFormulaBaseRow(calc.base_row || 1);
    setFormulaCellMode(calc.cell_mode === 'fixed' ? 'fixed' : 'relative');
    setFormulaBarError(null);
    setLastClickedCell(null);
    setRangeAnchorCell(null);
    lastActionWasCellClickRef.current = false;
    setShowFormulaBar(true);
    setTimeout(() => formulaInputRef.current?.focus(), 30);
  }

  function insertSnippetIntoFormula(snippet: string, isOperator = false) {
    lastActionWasCellClickRef.current = false;
    if (snippet === ':' && lastClickedCell && !rangeAnchorCell) {
      setRangeAnchorCell(lastClickedCell);
    } else if (snippet !== ':') {
      setRangeAnchorCell(null);
    }
    setFormulaExpr((prev) => {
      const base = prev.trim() === '' ? '=' : prev;
      const inputEl = formulaInputRef.current;
      if (inputEl && typeof inputEl.selectionStart === 'number' && typeof inputEl.selectionEnd === 'number') {
        const start = inputEl.selectionStart;
        const end = inputEl.selectionEnd;
        const nextVal = base.slice(0, start) + snippet + base.slice(end);
        const caret = start + snippet.length;
        setTimeout(() => {
          inputEl.focus();
          inputEl.setSelectionRange(caret, caret);
        }, 0);
        return nextVal;
      }
      if (!isOperator && (base === '=' || base.endsWith('='))) {
        return `${base}${snippet}`;
      }
      return `${base}${snippet}`;
    });
  }

  function toggleDollarOnLastCellRef() {
    setFormulaExpr((prev) => {
      const match = /^(.*?)(\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)$/.exec(prev.trimEnd());
      if (!match) return prev;
      const prefix = match[1];
      const token = match[2];
      const cellMatch = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/.exec(token);
      if (!cellMatch) return prev;
      const hasAbsCol = cellMatch[1] === '$';
      const hasAbsRow = cellMatch[3] === '$';
      const col = cellMatch[2].toUpperCase();
      const row = cellMatch[4];
      const nextToken =
        !hasAbsCol && !hasAbsRow
          ? `$${col}$${row}`
          : hasAbsCol && hasAbsRow
            ? `${col}$${row}`
            : !hasAbsCol && hasAbsRow
              ? `$${col}${row}`
              : `${col}${row}`;
      return `${prefix}${nextToken}`;
    });
    lastActionWasCellClickRef.current = false;
    formulaInputRef.current?.focus();
  }

  function handleCellClickInFormulaMode(colIndex: number, rowIndex: number, isShift: boolean) {
    if (!showFormulaBar) return;
    if (colIndex >= editableGridColNames.length) return;
    const coord = formatCellCoord(colIndex, rowIndex);
    setFormulaBarError(null);

    if ((isShift && lastClickedCell) || rangeAnchorCell) {
      const anchor = rangeAnchorCell ?? lastClickedCell!;
      const anchorCoord = formatCellCoord(anchor.colIndex, anchor.rowIndex);
      const rangeStr = `${anchorCoord}:${coord}`;
      setFormulaExpr((prev) => {
        const trimmed = prev.trimEnd();
        if (trimmed === `=${anchorCoord}`) {
          return `=SUMA(${rangeStr})`;
        }
        if (trimmed.endsWith(':')) {
          return `${trimmed}${coord}`;
        }
        if (trimmed.endsWith(anchorCoord)) {
          return `${trimmed.slice(0, trimmed.length - anchorCoord.length)}${rangeStr}`;
        }
        return trimmed === '' || trimmed === '=' ? `=SUMA(${rangeStr})` : `${trimmed}${rangeStr}`;
      });
      setLastClickedCell({ colIndex, rowIndex });
      setRangeAnchorCell(null);
      lastActionWasCellClickRef.current = false;
      formulaInputRef.current?.focus();
      return;
    }

    setFormulaExpr((prev) => {
      const trimmed = prev.trimEnd();
      if (trimmed === '' || trimmed === '=') {
        setFormulaBaseRow(rowIndex);
        return `=${coord}`;
      }
      if (lastActionWasCellClickRef.current && lastClickedCell) {
        const prevCoord = formatCellCoord(lastClickedCell.colIndex, lastClickedCell.rowIndex);
        if (trimmed.endsWith(prevCoord)) {
          return `${trimmed.slice(0, trimmed.length - prevCoord.length)}${coord}`;
        }
      }
      const needsComma = /[A-Za-z0-9_)\]]$/.test(trimmed);
      return needsComma ? `${trimmed}, ${coord}` : `${trimmed}${coord}`;
    });

    setLastClickedCell({ colIndex, rowIndex });
    lastActionWasCellClickRef.current = true;
    formulaInputRef.current?.focus();
  }

  async function handleSaveFormula(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTableMeta) return;
    setSavingFormula(true);
    setFormulaBarError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        formulas: TableCalculatedColumn[];
        autoExport?: { enabled: boolean } | null;
      }>(
        `/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/formulas`,
        {
          method: 'POST',
          token,
          body: {
            id: editingFormulaId,
            columnName: formulaColName.trim(),
            formula: formulaExpr.trim(),
            format: formulaFormat,
            decimals: formulaDecimals,
            baseRow: formulaBaseRow,
            cellMode: formulaCellMode,
          },
        }
      );
      setCalculatedCols(res.formulas ?? []);
      setShowFormulaBar(false);
      setEditingFormulaId(null);
      setNotice(
        res.autoExport?.enabled
          ? `Columna calculada "${formulaColName.trim()}" guardada y exportada para MySQL/phpMyAdmin.`
          : `Columna calculada "${formulaColName.trim()}" guardada correctamente.`
      );
    } catch (err) {
      setFormulaBarError(err instanceof Error ? err.message : 'No se pudo guardar el cálculo.');
    } finally {
      setSavingFormula(false);
    }
  }

  async function handleDeleteFormula(calc: TableCalculatedColumn) {
    if (!activeTableMeta) return;
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; autoExport?: { enabled: boolean } | null }>(
        `/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/formulas/${calc.id}`,
        { method: 'DELETE', token }
      );
      setCalculatedCols((prev) => prev.filter((c) => c.id !== calc.id));
      clearColumnFilter(calc.column_name);
      if (editingFormulaId === calc.id) {
        setShowFormulaBar(false);
        setEditingFormulaId(null);
      }
      setNotice(
        res.autoExport?.enabled
          ? `Columna calculada "${calc.column_name}" eliminada y sincronizada con MySQL/phpMyAdmin.`
          : `Columna calculada "${calc.column_name}" eliminada.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el cálculo.');
    }
  }

  function handleExportTableCsv() {
    if (!activeTableMeta) return;
    const allColNames = [
      ...activeTableMeta.columns.map((c) => c.name),
      ...calculatedCols.map((c) => c.column_name),
    ];
    const escapeCell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[;"\n\r,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [allColNames.map(escapeCell).join(',')];
    visibleRowIndices.forEach((origIdx) => {
      const r = evaluatedData.mergedRows[origIdx];
      const rowCells = activeTableMeta.columns.map((c) => r[c.name]);
      const calcCells = calculatedCols.map(
        (calc) => evaluatedData.calcResults[origIdx]?.[calc.column_name]?.display ?? ''
      );
      lines.push([...rowCells, ...calcCells].map(escapeCell).join(','));
    });

    if (showTotalsRow && visibleRowIndices.length > 0) {
      const totalCells = [
        ...activeTableMeta.columns.map((col, idx) => {
          const isNum =
            !col.pk &&
            (col.type.toUpperCase().includes('INT') || col.type.toUpperCase().includes('REAL'));
          const op = getColumnSummaryOp(col.name, false, isNum, col.pk);
          if (idx === 0 && op === 'none') return 'Total';
          if (op === 'none') return '';
          const summary = computeColumnSummary(
            visibleRowIndices.map((origIdx) => rows[origIdx][col.name]),
            op
          );
          return `${SUMMARY_OP_LABELS[op]}: ${summary.display}`;
        }),
        ...calculatedCols.map((calc) => {
          const isCalcNum = calc.format !== 'text';
          const op = getColumnSummaryOp(`calc:${calc.column_name}`, isCalcNum, false, false);
          if (op === 'none') return '';
          const summary = computeColumnSummary(
            visibleRowIndices.map((origIdx) => evaluatedData.calcResults[origIdx]?.[calc.column_name]?.raw),
            op
          );
          return `${SUMMARY_OP_LABELS[op]}: ${summary.display}`;
        }),
      ];
      lines.push(totalCells.map(escapeCell).join(','));
    }

    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${activeTableMeta.name}_calculos.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function openCreateRowModal() {
    if (!activeTableMeta) return;
    const initial: Record<string, string> = {};
    for (const col of activeTableMeta.columns) {
      if (!col.pk && col.name !== 'created_at') {
        initial[col.name] = '';
      }
    }
    setRowForm(initial);
    setEditingRowId(null);
    setRowModalMode('create');
    setError(null);
  }

  function openEditRowModal(row: Record<string, unknown>) {
    if (!activeTableMeta) return;
    const pkCol = activeTableMeta.columns.find((c) => c.pk)?.name ?? 'id';
    const initial: Record<string, string> = {};
    for (const col of activeTableMeta.columns) {
      if (!col.pk) {
        const val = row[col.name];
        initial[col.name] = val === null || val === undefined ? '' : String(val);
      }
    }
    setRowForm(initial);
    setEditingRowId(Number(row[pkCol]));
    setRowModalMode('edit');
    setError(null);
  }

  async function handleSaveRow(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTableMeta) return;
    setSavingRow(true);
    setError(null);

    const payload: Record<string, string | number | null> = {};
    for (const col of activeTableMeta.columns) {
      if (col.pk) continue;
      if (rowModalMode === 'create' && col.name === 'created_at' && !rowForm[col.name]) continue;
      const raw = rowForm[col.name] ?? '';
      if (raw === '') {
        payload[col.name] = null;
      } else if (col.type.toUpperCase().includes('INT')) {
        const parsed = Number(raw);
        payload[col.name] = Number.isNaN(parsed) ? raw : Math.trunc(parsed);
      } else if (col.type.toUpperCase().includes('REAL')) {
        const parsed = Number(raw);
        payload[col.name] = Number.isNaN(parsed) ? raw : parsed;
      } else {
        payload[col.name] = raw;
      }
    }

    try {
      if (rowModalMode === 'create') {
        await apiRequest(`/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/rows`, {
          method: 'POST',
          token,
          body: payload,
        });
      } else if (rowModalMode === 'edit' && editingRowId !== null) {
        await apiRequest(
          `/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/rows/${editingRowId}`,
          {
            method: 'PATCH',
            token,
            body: payload,
          }
        );
      }
      setRowModalMode(null);
      await loadTables(activeTableMeta.name);
      await loadDistinctValues(activeTableMeta.name);
      await loadRows(activeTableMeta.name, search);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el registro.');
    } finally {
      setSavingRow(false);
    }
  }

  async function handleDeleteRow() {
    if (!activeTableMeta || deleteRowId === null) return;
    try {
      await apiRequest(
        `/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/rows/${deleteRowId}`,
        { method: 'DELETE', token }
      );
      setDeleteRowId(null);
      await loadTables(activeTableMeta.name);
      await loadDistinctValues(activeTableMeta.name);
      await loadRows(activeTableMeta.name, search);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el registro.');
      setDeleteRowId(null);
    }
  }

  async function handleCreateVisualTable(e: React.FormEvent) {
    e.preventDefault();
    setCreatingTable(true);
    setError(null);
    setNotice(null);
    try {
      const targetName = newTableName.trim();
      const res = await apiRequest<{ autoExport?: { enabled: boolean } | null }>('/api/db/tables', {
        method: 'POST',
        token,
        body: {
          tableName: targetName,
          columns: newColumns.map((c) => ({
            name: c.name.trim(),
            type: c.type,
            required: c.required,
            unique: c.unique,
          })),
        },
      });
      setShowCreateTable(false);
      setNewTableName('');
      setNewColumns([
        { name: 'nombre', type: 'TEXT', required: true, unique: false },
        { name: 'descripcion', type: 'TEXT', required: false, unique: false },
      ]);
      setNotice(
        res.autoExport?.enabled
          ? `Tabla "${targetName}" insertada y auto-exportada para MySQL/phpMyAdmin.`
          : `Tabla "${targetName}" insertada correctamente.`
      );
      await loadTables(targetName);
      setSubView('table');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la tabla.');
    } finally {
      setCreatingTable(false);
    }
  }

  async function handleCreateFromCsv(e: React.FormEvent) {
    e.preventDefault();
    setCreatingTable(true);
    setError(null);
    setNotice(null);

    const parsed = parseCsvContent(csvText);
    if (parsed.columns.length === 0) {
      setError('El contenido CSV debe incluir al menos una fila de encabezados.');
      setCreatingTable(false);
      return;
    }

    const targetName = sanitizeIdentifier(csvTableName, '');
    if (!targetName) {
      setError('Indica un nombre válido para la tabla destino.');
      setCreatingTable(false);
      return;
    }
    try {
      const res = await apiRequest<{
        tableName: string;
        insertedCount?: number;
      }>('/api/db/tables', {
        method: 'POST',
        token,
        body: {
          tableName: targetName,
          columns: parsed.columns,
          initialRows: canWrite ? parsed.rows : [],
        },
      });
      setShowCreateTable(false);
      setCsvTableName('');
      setCsvEncoding(null);
      setNotice(
        `Tabla "${res.tableName}" creada${
          res.insertedCount ? ` con ${res.insertedCount} fila(s) importadas` : ''
        }.`
      );
      await loadTables(res.tableName);
      setSubView('table');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo importar la tabla CSV.');
    } finally {
      setCreatingTable(false);
    }
  }

  async function handleCreateFromSql(e: React.FormEvent) {
    e.preventDefault();
    setCreatingTable(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        tableName: string;
        autoExport?: { enabled: boolean } | null;
      }>('/api/db/tables/import-sql', {
        method: 'POST',
        token,
        body: { sql: createSqlText },
      });
      setShowCreateTable(false);
      setNotice(
        res.autoExport?.enabled
          ? `Tabla "${res.tableName}" creada y auto-exportada para MySQL/phpMyAdmin.`
          : `Tabla "${res.tableName}" creada desde sentencia SQL.`
      );
      await loadTables(res.tableName);
      setSubView('table');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la tabla desde SQL.');
    } finally {
      setCreatingTable(false);
    }
  }

  async function handleAddColumn(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTableMeta) return;
    setAddingColumn(true);
    setError(null);
    try {
      await apiRequest(`/api/db/tables/${encodeURIComponent(activeTableMeta.name)}/columns`, {
        method: 'POST',
        token,
        body: { name: addColName.trim(), type: addColType },
      });
      setShowAddColumn(false);
      setAddColName('');
      setNotice(`Columna añadida a "${activeTableMeta.name}".`);
      await loadTables(activeTableMeta.name);
      await loadDistinctValues(activeTableMeta.name);
      await loadRows(activeTableMeta.name, search);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo añadir la columna.');
    } finally {
      setAddingColumn(false);
    }
  }

  async function handleDropTable() {
    if (!confirmDropTable) return;
    setError(null);
    try {
      await apiRequest(`/api/db/tables/${encodeURIComponent(confirmDropTable)}`, {
        method: 'DELETE',
        token,
      });
      const dropped = confirmDropTable;
      setConfirmDropTable(null);
      setSelectedTable('');
      clearAllFilters();
      setNotice(`Tabla "${dropped}" eliminada.`);
      await loadTables();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la tabla.');
      setConfirmDropTable(null);
    }
  }

  function toggleTableSelection(tableName: string) {
    setSelectedTableNames((prev) =>
      prev.includes(tableName) ? prev.filter((name) => name !== tableName) : [...prev, tableName]
    );
  }

  async function handleBulkDropTables() {
    if (!confirmBulkDropTables || confirmBulkDropTables.length === 0) return;
    setBulkDroppingTables(true);
    setError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedTables: string[];
        count: number;
      }>('/api/db/tables/bulk-delete', {
        method: 'POST',
        token,
        body: { tables: confirmBulkDropTables },
      });
      const deletedSet = new Set(res.deletedTables);
      if (deletedSet.has(selectedTable)) {
        setSelectedTable('');
        clearAllFilters();
      }
      setConfirmBulkDropTables(null);
      setSelectedTableNames([]);
      setMultiSelectTablesMode(false);
      setNotice(
        res.count === 1
          ? `Tabla "${res.deletedTables[0]}" eliminada.`
          : `${res.count} tablas eliminadas correctamente (${res.deletedTables.join(', ')}).`
      );
      await loadTables();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron eliminar las tablas seleccionadas.'
      );
      setConfirmBulkDropTables(null);
    } finally {
      setBulkDroppingTables(false);
    }
  }

  function openEditTableModal(targetTable?: TableMeta) {
    const target = targetTable ?? activeTableMeta;
    if (!target) return;
    setError(null);
    setEditTableError(null);
    setEditingTableTarget(target);
    setEditTableName(target.name);
    const editableCols: EditColumnDraft[] = target.columns
      .filter((c) => !c.pk)
      .map((c) => {
        const upper = c.type.toUpperCase();
        const mappedType: ColumnDraft['type'] = upper.includes('BOOL')
          ? 'BOOLEAN'
          : upper.includes('DATE') || upper.includes('TIME')
            ? 'DATETIME'
            : upper.includes('INT')
              ? 'INTEGER'
              : upper.includes('REAL') || upper.includes('FLOAT') || upper.includes('DOUBLE')
                ? 'REAL'
                : 'TEXT';
        return {
          originalName: c.name,
          name: c.name,
          type: mappedType,
          required: c.notnull,
          unique: Boolean(c.unique),
        };
      });
    setEditColumns(
      editableCols.length > 0
        ? editableCols
        : [{ name: 'nombre', type: 'TEXT', required: false, unique: false }]
    );
    setShowEditTable(true);
  }

  function moveEditColumn(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= editColumns.length) return;
    setEditColumns((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  }

  async function handleSaveTableEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTableTarget) return;
    setSavingTableEdit(true);
    setEditTableError(null);
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<{
        ok: boolean;
        tableName: string;
        autoExport?: { enabled: boolean } | null;
      }>(`/api/db/tables/${encodeURIComponent(editingTableTarget.name)}`, {
        method: 'PUT',
        token,
        body: {
          newTableName: editTableName.trim(),
          columns: editColumns.map((c) => ({
            originalName: c.originalName,
            name: c.name.trim(),
            type: c.type,
            required: c.required,
            unique: c.unique,
          })),
        },
      });
      setShowEditTable(false);
      setEditingTableTarget(null);
      clearAllFilters();
      setSubView('table');
      setNotice(
        res.autoExport?.enabled
          ? `Estructura de la tabla "${res.tableName}" actualizada y sincronizada para MySQL/phpMyAdmin.`
          : `Estructura de la tabla "${res.tableName}" actualizada correctamente.`
      );
      await loadTables(res.tableName);
      await loadDistinctValues(res.tableName);
      await loadRows(res.tableName, '');
    } catch (err) {
      setEditTableError(err instanceof Error ? err.message : 'No se pudo actualizar la tabla.');
    } finally {
      setSavingTableEdit(false);
    }
  }

  async function handleCsvFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const buffer = await file.arrayBuffer();
    const { text, encoding } = decodeCsvBuffer(buffer);
    setCsvText(text);
    setCsvEncoding(encoding);
    if (!csvTableName.trim()) {
      const suggested = sanitizeIdentifier(file.name.replace(/\.[^.]+$/, ''), 'datos_importados');
      setCsvTableName(suggested);
    }
    e.target.value = '';
  }

  async function handleRunSql(e: React.FormEvent) {
    e.preventDefault();
    setRunningSql(true);
    setError(null);
    try {
      const data = await apiRequest<{
        columns: string[];
        rows: Record<string, unknown>[];
        rowCount: number;
        durationMs: number;
      }>('/api/db/sql', {
        method: 'POST',
        token,
        body: { query: sqlQuery },
      });
      setSqlResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al ejecutar la consulta.');
    } finally {
      setRunningSql(false);
    }
  }

  const csvPreview = useMemo(
    () =>
      showCreateTable && createTab === 'csv'
        ? parseCsvContent(csvText)
        : { columns: [], rows: [], columnMappings: [], delimiter: ',' },
    [showCreateTable, createTab, csvText]
  );

  if (!canRead) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-base font-semibold text-slate-900">Acceso restringido a Base de Datos</p>
        <p className="mt-1.5 text-sm text-slate-600">
          Tu rol actual ({user.roleName}) no incluye el permiso <span className="font-mono">db.read</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900 p-1"
            aria-label="Cerrar alerta"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700 hover:text-emerald-950 p-1"
            aria-label="Cerrar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Lista lateral de tablas */}
        <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Database className="w-4 h-4 text-slate-500" aria-hidden="true" />
              <span>Tablas</span>
            </div>
            {canSchema && (
              <div className="flex items-center gap-1">
                {tables.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMultiSelectTablesMode((prev) => {
                        const next = !prev;
                        if (!next) setSelectedTableNames([]);
                        return next;
                      });
                    }}
                    title={
                      multiSelectTablesMode
                        ? 'Salir de selección múltiple'
                        : 'Seleccionar varias tablas para eliminar'
                    }
                    className={`h-8 px-2 rounded-md text-xs font-medium transition-colors flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                      multiSelectTablesMode
                        ? 'bg-red-50 text-red-700 hover:bg-red-100'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    <span>{multiSelectTablesMode ? 'Listo' : 'Múltiple'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setShowCreateTable(true);
                  }}
                  className="h-8 px-2.5 rounded-md text-xs font-medium text-blue-700 hover:bg-blue-50 transition-colors flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Insertar</span>
                </button>
              </div>
            )}
          </div>

          {canSchema && multiSelectTablesMode && tables.length > 0 && (
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() =>
                  setSelectedTableNames((prev) =>
                    prev.length === tables.length ? [] : tables.map((t) => t.name)
                  )
                }
                className="font-medium text-blue-700 hover:underline cursor-pointer"
              >
                {selectedTableNames.length === tables.length
                  ? 'Deseleccionar todas'
                  : 'Seleccionar todas'}
              </button>
              <button
                type="button"
                disabled={selectedTableNames.length === 0}
                onClick={() => setConfirmBulkDropTables(selectedTableNames)}
                className="h-7 px-2.5 rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Eliminar ({selectedTableNames.length})</span>
              </button>
            </div>
          )}

          {loadingTables ? (
            <div className="p-4 space-y-2">
              <div className="h-9 bg-slate-100 rounded-md animate-pulse" />
              <div className="h-9 bg-slate-100 rounded-md animate-pulse" />
              <div className="h-9 bg-slate-100 rounded-md animate-pulse" />
            </div>
          ) : tables.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No hay tablas disponibles.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {tables.map((t) => {
                const isSelected = t.name === selectedTable && subView === 'table';
                const isChecked = selectedTableNames.includes(t.name);
                return (
                  <li key={t.name}>
                    {multiSelectTablesMode && canSchema ? (
                      <label
                        className={`w-full px-4 py-2.5 flex items-center justify-between gap-2 text-sm transition-colors cursor-pointer ${
                          isChecked
                            ? 'bg-red-50/70 text-red-900 font-medium'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleTableSelection(t.name)}
                            className="rounded border-slate-300 text-red-600"
                          />
                          <span className="truncate font-mono text-xs">{t.name}</span>
                        </span>
                        <span className="text-xs text-slate-500 tabular-nums shrink-0">
                          {t.rowCount}
                        </span>
                      </label>
                    ) : (
                      <div
                        className={`w-full flex items-center justify-between gap-1 pr-2 transition-colors ${
                          isSelected
                            ? 'bg-blue-50/70 text-blue-800 font-medium'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTable(t.name);
                            clearAllFilters();
                            setSubView('table');
                          }}
                          className="flex-1 min-w-0 px-4 py-2.5 text-left flex items-center justify-between gap-2 text-sm cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Table2 className="w-4 h-4 shrink-0 opacity-70" aria-hidden="true" />
                            <span className="truncate font-mono text-xs">{t.name}</span>
                          </span>
                          <span className="text-xs text-slate-500 tabular-nums shrink-0">
                            {t.rowCount}
                          </span>
                        </button>
                        {canSchema && (
                          <button
                            type="button"
                            onClick={() => openEditTableModal(t)}
                            title={`Editar estructura de ${t.name}`}
                            aria-label={`Editar tabla ${t.name}`}
                            className="p-1.5 rounded-md text-slate-400 hover:text-blue-700 hover:bg-blue-100/70 transition-colors shrink-0 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Área principal */}
        <div className="lg:col-span-9 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setSubView('table')}
                className={`h-8 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  subView === 'table'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Explorador de datos
              </button>
              {canSql && (
                <button
                  type="button"
                  onClick={() => setSubView('sql')}
                  className={`h-8 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    subView === 'sql'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Consola SQL
                </button>
              )}
              <button
                type="button"
                onClick={() => setSubView('backup')}
                className={`h-8 px-3 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  subView === 'backup'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <DatabaseBackup className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Respaldos SQL</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
              {subView === 'table' && activeTableMeta && (
                <div className="relative w-full sm:w-56">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar registros..."
                    className="h-9 pl-9 pr-3 w-full rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              )}

              {canSchema && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setShowCreateTable(true);
                  }}
                  className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Insertar tabla</span>
                </button>
              )}

              {subView === 'table' && activeTableMeta && canWrite && (
                <button
                  type="button"
                  onClick={openCreateRowModal}
                  className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Nuevo registro</span>
                </button>
              )}
            </div>
          </div>

          {subView === 'table' ? (
            !activeTableMeta ? (
              <div className="p-12 text-center">
                <p className="text-sm font-medium text-slate-900">
                  {tables.length === 0
                    ? 'Aún no hay tablas en la base de datos.'
                    : 'Selecciona una tabla de la izquierda para consultar sus registros.'}
                </p>
                {canSchema && (
                  <button
                    type="button"
                    onClick={() => setShowCreateTable(true)}
                    className="mt-4 h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Insertar primera tabla</span>
                  </button>
                )}
              </div>
            ) : (
              <div>
                <div className="px-5 py-2.5 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-slate-900">
                      {activeTableMeta.name}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{activeTableMeta.columns.length} columnas</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{rows.length} filas mostradas</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {(canWrite || canSchema) && (
                      <button
                        type="button"
                        onClick={() => (showFormulaBar ? setShowFormulaBar(false) : openNewFormulaBar())}
                        className={`h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                          showFormulaBar
                            ? 'border-emerald-500 bg-emerald-600 text-white'
                            : 'border-emerald-200 bg-emerald-50/80 hover:bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        <Calculator className="w-3.5 h-3.5" />
                        <span>{showFormulaBar ? 'Cerrar fórmula (fx)' : 'Fórmula entre celdas (fx)'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowTotalsRow((prev) => !prev)}
                      className={`h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                        showTotalsRow
                          ? 'border-blue-300 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span>Σ Totales</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportTableCsv}
                      disabled={rows.length === 0}
                      className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Exportar CSV</span>
                    </button>
                    {canSchema && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditTableModal()}
                          className="h-7 px-2.5 rounded-md border border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-xs font-medium text-blue-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar tabla</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAddColumn(true)}
                          className="text-xs font-medium text-slate-700 hover:text-blue-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Columns3 className="w-3.5 h-3.5" />
                          <span>Añadir columna</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDropTable(activeTableMeta.name)}
                          className="text-xs font-medium text-slate-600 hover:text-red-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Eliminar tabla</span>
                        </button>
                      </>
                    )}
                    {!canWrite && <span className="text-slate-500">Solo lectura</span>}
                  </div>
                </div>

                {/* Barra interactiva de fórmulas entre celdas estilo Excel */}
                {showFormulaBar && (
                  <form
                    onSubmit={handleSaveFormula}
                    className="px-5 py-3.5 border-b border-emerald-200 bg-emerald-50/50 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold text-emerald-900">
                          {editingFormulaId
                            ? `Editando columna calculada`
                            : `Nueva columna calculada en ${activeTableMeta.name}`}
                        </span>
                        <span className="mx-2 text-slate-400">·</span>
                        <span>
                          Haz clic en cualquier celda de la tabla (ej.{' '}
                          <span className="font-mono text-slate-900">B1</span>,{' '}
                          <span className="font-mono text-slate-900">C1</span>) o usa{' '}
                          <span className="font-mono text-slate-900">Shift+clic</span> para rangos (
                          <span className="font-mono text-slate-900">B1:D1</span>).
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowFormulaFunctions((prev) => !prev)}
                        className="text-xs font-medium text-blue-700 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        {showFormulaFunctions ? 'Ocultar funciones' : 'Ver funciones Excel'}
                      </button>
                    </div>

                    {formulaBarError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                      >
                        {formulaBarError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Nombre de nueva columna
                        </label>
                        <input
                          type="text"
                          required
                          pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                          value={formulaColName}
                          onChange={(e) => setFormulaColName(e.target.value)}
                          placeholder="ej. total_neto"
                          className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        />
                      </div>

                      <div className="md:col-span-5">
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Fórmula fx (ej. =B1*C1, =SUMA(B1:D1), =C2-C1)
                        </label>
                        <div className="flex items-center h-9 rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-emerald-600/20 focus-within:border-emerald-600">
                          <span className="px-2.5 h-full flex items-center bg-slate-100 border-r border-slate-200 font-mono text-xs font-semibold text-emerald-800 select-none">
                            fx
                          </span>
                          <input
                            ref={formulaInputRef}
                            type="text"
                            required
                            value={formulaExpr}
                            onChange={(e) => {
                              lastActionWasCellClickRef.current = false;
                              setFormulaExpr(e.target.value);
                            }}
                            placeholder="=B1 * C1"
                            className="flex-1 h-full px-2.5 font-mono text-xs text-slate-900 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Formato
                        </label>
                        <div className="flex gap-1.5">
                          <select
                            value={formulaFormat}
                            onChange={(e) => setFormulaFormat(e.target.value as FormulaFormat)}
                            className="flex-1 h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            <option value="number">Número</option>
                            <option value="currency">Moneda (€)</option>
                            <option value="percent">Porcentaje (%)</option>
                            <option value="text">Texto</option>
                          </select>
                          {formulaFormat !== 'text' && (
                            <select
                              aria-label="Decimales"
                              value={formulaDecimals}
                              onChange={(e) => setFormulaDecimals(Number(e.target.value))}
                              className="w-14 h-9 px-1.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                            >
                              <option value={0}>0d</option>
                              <option value={1}>1d</option>
                              <option value={2}>2d</option>
                              <option value={3}>3d</option>
                              <option value={4}>4d</option>
                            </select>
                          )}
                        </div>
                      </div>

                      <div className="md:col-span-2 flex items-center gap-1.5">
                        <button
                          type="submit"
                          disabled={savingFormula}
                          className="flex-1 h-9 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          {savingFormula
                            ? 'Guardando...'
                            : editingFormulaId
                              ? 'Actualizar'
                              : 'Crear columna'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowFormulaBar(false);
                            setEditingFormulaId(null);
                            setRangeAnchorCell(null);
                          }}
                          title="Cancelar fórmula"
                          className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-700 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Barra rápida de operadores, fijado $ y modo por fila */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] text-slate-500 mr-1">Operadores:</span>
                        {['+', '-', '*', '/', '(', ')', '&'].map((op) => (
                          <button
                            key={op}
                            type="button"
                            onClick={() => insertSnippetIntoFormula(op, true)}
                            className="w-7 h-7 rounded border border-slate-300 bg-white hover:bg-slate-100 font-mono text-xs font-semibold text-slate-800 cursor-pointer"
                          >
                            {op}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => insertSnippetIntoFormula(':', true)}
                          title="Crear rango de celdas (ej. B1:D1)"
                          className={`h-7 px-2 rounded border font-mono text-[11px] cursor-pointer ${
                            rangeAnchorCell
                              ? 'border-blue-500 bg-blue-600 text-white'
                              : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
                          }`}
                        >
                          {rangeAnchorCell
                            ? `Rango desde ${formatCellCoord(rangeAnchorCell.colIndex, rangeAnchorCell.rowIndex)}...`
                            : ': Rango'}
                        </button>
                        <button
                          type="button"
                          onClick={toggleDollarOnLastCellRef}
                          title="Alternar celda absoluta ($) como en Excel ($B$1)"
                          className="h-7 px-2 rounded border border-slate-300 bg-white hover:bg-slate-100 font-mono text-[11px] text-slate-800 cursor-pointer"
                        >
                          $ Fijar
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700">
                          <span>Aplicación:</span>
                          <select
                            value={formulaCellMode}
                            onChange={(e) =>
                              setFormulaCellMode(
                                e.target.value === 'fixed' ? 'fixed' : 'relative'
                              )
                            }
                            className="h-7 px-2 rounded border border-slate-300 bg-white text-[11px] text-slate-900"
                          >
                            <option value="relative">Rellenar por fila (tipo Excel)</option>
                            <option value="fixed">Celdas fijas exactas</option>
                          </select>
                        </label>
                        {formulaCellMode === 'relative' && (
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-700">
                            <span>Fila base:</span>
                            <input
                              type="number"
                              min={1}
                              max={Math.max(1, rows.length)}
                              value={formulaBaseRow}
                              onChange={(e) =>
                                setFormulaBaseRow(
                                  Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1)
                                )
                              }
                              className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white font-mono text-[11px] text-slate-900 tabular-nums"
                            />
                          </label>
                        )}
                      </div>
                    </div>

                    {showFormulaFunctions && (
                      <div className="pt-2 border-t border-emerald-200/70 flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-slate-600 mr-1">Funciones:</span>
                        {EXCEL_FUNCTION_SNIPPETS.map((fn) => (
                          <button
                            key={fn.label}
                            type="button"
                            title={fn.description}
                            onClick={() => insertSnippetIntoFormula(fn.snippet, false)}
                            className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-blue-50 hover:border-blue-300 font-mono text-[11px] text-blue-800 cursor-pointer"
                          >
                            {fn.label}()
                          </button>
                        ))}
                      </div>
                    )}
                  </form>
                )}

                {/* Interfaz de filtros rápidos estilo Excel por columna (contraíble) */}
                <div className="border-b border-slate-200 bg-white">
                  <div className="px-5 py-2 flex flex-wrap items-center justify-between gap-2.5 bg-slate-50/40">
                    <button
                      type="button"
                      aria-expanded={showQuickFilters}
                      onClick={() => setShowQuickFilters((prev) => !prev)}
                      className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 hover:text-slate-900 py-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {showQuickFilters ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      )}
                      <Filter className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>Filtros rápidos</span>
                      <span className="text-slate-400 font-normal" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-500 font-normal tabular-nums">
                        {activeFilterEntries.length > 0
                          ? `${activeFilterEntries.length} ${
                              activeFilterEntries.length === 1 ? 'activo' : 'activos'
                            }`
                          : `${filterableColumns.length} columnas`}
                      </span>
                      <span className="text-[11px] text-slate-400 font-normal">
                        ({showQuickFilters ? 'ocultar' : 'mostrar'})
                      </span>
                    </button>

                    <div className="flex items-center gap-2.5 shrink-0 text-xs">
                      {(activeFilterEntries.length > 0 || sortConfig || search) && (
                        <>
                          <span className="text-slate-500 tabular-nums">
                            {visibleRowIndices.length} de {rows.length} filas
                          </span>
                          <button
                            type="button"
                            onClick={clearAllFilters}
                            className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Limpiar filtros</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {showQuickFilters && (
                    <div className="px-5 py-2.5 border-t border-slate-100 flex flex-wrap items-center gap-1.5 min-w-0">
                      {filterableColumns.map((col) => {
                        const colFilter = columnFilters[col.key];
                        const isActive = isColumnFilterActive(colFilter);
                        const isOpen = openFilterCol === col.key;
                        const isSorted = sortConfig?.colName === col.key;
                        return (
                          <div key={`qf_${col.key}`} className="inline-flex items-center">
                            <button
                              type="button"
                              onClick={() =>
                                setOpenFilterCol((prev) => (prev === col.key ? null : col.key))
                              }
                              className={`h-7 px-2 rounded-md border text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                                isOpen
                                  ? 'border-blue-600 bg-blue-600 text-white'
                                  : isActive || isSorted
                                    ? 'border-blue-300 bg-blue-50 text-blue-900 font-medium'
                                    : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100 text-slate-700'
                              }`}
                              title={`Filtrar columna ${col.label} (${col.letter})`}
                            >
                              <span
                                className={`font-mono text-[10px] ${
                                  isOpen
                                    ? 'text-blue-100'
                                    : col.isCalculated
                                      ? 'text-emerald-700'
                                      : 'text-slate-400'
                                }`}
                              >
                                {col.letter}
                              </span>
                              <span>
                                {isActive
                                  ? formatFilterBadgeSummary(col.label, colFilter!)
                                  : col.label}
                              </span>
                              {isSorted && (
                                <span className="font-mono text-[10px]">
                                  {sortConfig!.dir === 'asc' ? '↑' : '↓'}
                                </span>
                              )}
                            </button>
                            {isActive && (
                              <button
                                type="button"
                                onClick={() => clearColumnFilter(col.key)}
                                title={`Quitar filtro de ${col.label}`}
                                aria-label={`Quitar filtro de ${col.label}`}
                                className="ml-0.5 p-1 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Panel desplegable de AutoFiltro estilo Excel para la columna seleccionada */}
                  {showQuickFilters &&
                    openFilterCol &&
                    (() => {
                      const colMeta = filterableColumns.find((c) => c.key === openFilterCol);
                      if (!colMeta) return null;
                      const stats = columnValueStats[openFilterCol] ?? {
                        uniqueEntries: [],
                        minNum: null,
                        maxNum: null,
                        hasNumericValues: colMeta.isNumericType,
                      };
                      const currentFilter = columnFilters[openFilterCol] ?? {};
                      const searchNeedle = (currentFilter.searchText ?? '').trim().toLowerCase();
                      const filteredEntries = searchNeedle
                        ? stats.uniqueEntries.filter(
                            (e) =>
                              e.label.toLowerCase().includes(searchNeedle) ||
                              e.key.toLowerCase().includes(searchNeedle)
                          )
                        : stats.uniqueEntries;
                      const selectedSet =
                        currentFilter.selectedValues !== undefined
                          ? new Set(currentFilter.selectedValues)
                          : null;
                      const numOp = currentFilter.numOp ?? 'between';

                      return (
                        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/90 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-slate-900">
                                Filtro Excel · {colMeta.letter} · {colMeta.label}
                              </span>
                              <span className="text-slate-400" aria-hidden="true">
                                ·
                              </span>
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSortConfig((prev) =>
                                      prev?.colName === openFilterCol && prev.dir === 'asc'
                                        ? null
                                        : { colName: openFilterCol, dir: 'asc' }
                                    )
                                  }
                                  className={`h-7 px-2 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                                    sortConfig?.colName === openFilterCol && sortConfig.dir === 'asc'
                                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  <ArrowUp className="w-3 h-3" />
                                  <span>
                                    {stats.hasNumericValues ? 'Menor a mayor' : 'Orden A → Z'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSortConfig((prev) =>
                                      prev?.colName === openFilterCol && prev.dir === 'desc'
                                        ? null
                                        : { colName: openFilterCol, dir: 'desc' }
                                    )
                                  }
                                  className={`h-7 px-2 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                                    sortConfig?.colName === openFilterCol &&
                                    sortConfig.dir === 'desc'
                                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  <ArrowDown className="w-3 h-3" />
                                  <span>
                                    {stats.hasNumericValues ? 'Mayor a menor' : 'Orden Z → A'}
                                  </span>
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {isColumnFilterActive(currentFilter) && (
                                <button
                                  type="button"
                                  onClick={() => clearColumnFilter(openFilterCol)}
                                  className="h-7 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer"
                                >
                                  Restablecer columna
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setOpenFilterCol(null)}
                                className="h-7 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer"
                              >
                                Cerrar
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                            {/* Buscar valores + Lista de valores únicos tipo Excel */}
                            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-3 space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                  htmlFor="excel-col-search"
                                  className="text-xs font-medium text-slate-800"
                                >
                                  Buscar o seleccionar valores ({stats.uniqueEntries.length})
                                </label>
                                <div className="flex items-center gap-2 text-[11px]">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateColumnFilter(openFilterCol, {
                                        selectedValues: undefined,
                                      })
                                    }
                                    className="font-medium text-blue-700 hover:underline cursor-pointer"
                                  >
                                    Seleccionar todo
                                  </button>
                                  <span className="text-slate-300">·</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateColumnFilter(openFilterCol, {
                                        selectedValues: [],
                                      })
                                    }
                                    className="font-medium text-slate-600 hover:underline cursor-pointer"
                                  >
                                    Ninguno
                                  </button>
                                </div>
                              </div>

                              <div className="relative">
                                <Search
                                  className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                                  aria-hidden="true"
                                />
                                <input
                                  id="excel-col-search"
                                  type="search"
                                  value={currentFilter.searchText ?? ''}
                                  onChange={(e) =>
                                    updateColumnFilter(openFilterCol, {
                                      searchText: e.target.value,
                                    })
                                  }
                                  placeholder={`Buscar texto o valor en ${colMeta.label}...`}
                                  className="h-8 w-full pl-8 pr-3 rounded-md border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                                />
                              </div>

                              <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-md">
                                {filteredEntries.length === 0 ? (
                                  <div className="p-3 text-center text-xs text-slate-500">
                                    No hay valores que coincidan con la búsqueda.
                                  </div>
                                ) : (
                                  filteredEntries.map((entry) => {
                                    const checked =
                                      selectedSet === null || selectedSet.has(entry.key);
                                    return (
                                      <label
                                        key={entry.key}
                                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 cursor-pointer"
                                      >
                                        <span className="flex items-center gap-2 min-w-0">
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() => {
                                              const allKeys = stats.uniqueEntries.map(
                                                (u) => u.key
                                              );
                                              const baseSet =
                                                selectedSet !== null
                                                  ? new Set(selectedSet)
                                                  : new Set(allKeys);
                                              if (baseSet.has(entry.key)) {
                                                baseSet.delete(entry.key);
                                              } else {
                                                baseSet.add(entry.key);
                                              }
                                              if (baseSet.size === allKeys.length) {
                                                updateColumnFilter(openFilterCol, {
                                                  selectedValues: undefined,
                                                });
                                              } else {
                                                updateColumnFilter(openFilterCol, {
                                                  selectedValues: Array.from(baseSet),
                                                });
                                              }
                                            }}
                                            className="rounded border-slate-300 text-blue-700"
                                          />
                                          <span
                                            className={`truncate ${
                                              entry.key === NULL_VALUE_KEY
                                                ? 'italic text-slate-400'
                                                : 'text-slate-800'
                                            }`}
                                          >
                                            {entry.label}
                                          </span>
                                        </span>
                                        <span className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
                                          {entry.count}
                                        </span>
                                      </label>
                                    );
                                  })
                                )}
                              </div>
                            </div>

                            {/* Rango numérico y condiciones */}
                            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-3 space-y-2.5 flex flex-col justify-between">
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-medium text-slate-800">
                                    Rango numérico y condición
                                  </span>
                                  {stats.minNum !== null && stats.maxNum !== null && (
                                    <span className="font-mono text-[11px] tabular-nums text-slate-500">
                                      Mín {stats.minNum} · Máx {stats.maxNum}
                                    </span>
                                  )}
                                </div>

                                <div>
                                  <label className="block text-[11px] text-slate-600 mb-1">
                                    Condición numérica
                                  </label>
                                  <select
                                    value={numOp}
                                    onChange={(e) =>
                                      updateColumnFilter(openFilterCol, {
                                        numOp: e.target.value as NumericFilterOp,
                                      })
                                    }
                                    className="h-8 w-full px-2.5 rounded-md border border-slate-300 bg-white text-xs text-slate-900"
                                  >
                                    <option value="between">Entre rango (Mínimo – Máximo)</option>
                                    <option value="gt">Mayor que (&gt;)</option>
                                    <option value="gte">Mayor o igual que (≥)</option>
                                    <option value="lt">Menor que (&lt;)</option>
                                    <option value="lte">Menor o igual que (≤)</option>
                                    <option value="eq">Igual a (=)</option>
                                    <option value="neq">Distinto de (≠)</option>
                                  </select>
                                </div>

                                <div
                                  className={`grid gap-2 ${
                                    numOp === 'between' ? 'grid-cols-2' : 'grid-cols-1'
                                  }`}
                                >
                                  <div>
                                    <label className="block text-[11px] text-slate-600 mb-1">
                                      {numOp === 'between' ? 'Desde (Mínimo)' : 'Valor numérico'}
                                    </label>
                                    <input
                                      type="number"
                                      step="any"
                                      value={currentFilter.numMin ?? ''}
                                      onChange={(e) =>
                                        updateColumnFilter(openFilterCol, {
                                          numMin: e.target.value,
                                        })
                                      }
                                      placeholder={
                                        stats.minNum !== null ? `Ej. ${stats.minNum}` : '0'
                                      }
                                      className="h-8 w-full px-2.5 rounded-md border border-slate-300 font-mono text-xs tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                                    />
                                  </div>
                                  {numOp === 'between' && (
                                    <div>
                                      <label className="block text-[11px] text-slate-600 mb-1">
                                        Hasta (Máximo)
                                      </label>
                                      <input
                                        type="number"
                                        step="any"
                                        value={currentFilter.numMax ?? ''}
                                        onChange={(e) =>
                                          updateColumnFilter(openFilterCol, {
                                            numMax: e.target.value,
                                          })
                                        }
                                        placeholder={
                                          stats.maxNum !== null ? `Ej. ${stats.maxNum}` : '1000'
                                        }
                                        className="h-8 w-full px-2.5 rounded-md border border-slate-300 font-mono text-xs tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                                      />
                                    </div>
                                  )}
                                </div>
                              </div>

                              {(currentFilter.numMin?.trim() || currentFilter.numMax?.trim()) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateColumnFilter(openFilterCol, {
                                      numMin: '',
                                      numMax: '',
                                    })
                                  }
                                  className="h-7 px-2.5 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-600 self-start cursor-pointer"
                                >
                                  Limpiar rango numérico
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                </div>

                {loadingRows ? (
                  <div className="p-5 space-y-2.5">
                    <div className="h-9 bg-slate-100 rounded animate-pulse" />
                    <div className="h-9 bg-slate-100 rounded animate-pulse" />
                    <div className="h-9 bg-slate-100 rounded animate-pulse" />
                  </div>
                ) : rows.length === 0 ? (
                  <div className="p-12 text-center">
                    <p className="text-sm font-medium text-slate-900">
                      {search
                        ? 'No se encontraron registros que coincidan con la búsqueda global.'
                        : 'Esta tabla aún no contiene registros.'}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {search
                        ? 'Prueba con otro término o limpia el buscador.'
                        : canWrite
                          ? 'Puedes insertar el primer registro usando el botón superior.'
                          : 'Solicita permisos de escritura si necesitas agregar filas.'}
                    </p>
                    {search ? (
                      <button
                        type="button"
                        onClick={() => setSearch('')}
                        className="mt-4 h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Limpiar búsqueda</span>
                      </button>
                    ) : (
                      canWrite && (
                        <button
                          type="button"
                          onClick={openCreateRowModal}
                          className="mt-4 h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Insertar primer registro</span>
                        </button>
                      )
                    )}
                  </div>
                ) : visibleRowIndices.length === 0 ? (
                  <div className="p-12 text-center">
                    <p className="text-sm font-medium text-slate-900">
                      Ningún registro coincide con los filtros rápidos aplicados.
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Ajusta los valores seleccionados o el rango numérico en la barra superior.
                    </p>
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="mt-4 h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Limpiar filtros rápidos</span>
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-600">
                          <th className="w-11 px-2.5 py-2.5 text-center font-mono text-[11px] text-slate-400 border-r border-slate-200 bg-slate-100/70 select-none">
                            #
                          </th>
                          {activeTableMeta.columns.map((col, colIdx) => {
                            const hasFilter = isColumnFilterActive(columnFilters[col.name]);
                            const isSorted = sortConfig?.colName === col.name;
                            return (
                              <th key={col.name} className="px-4 py-2.5 whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-slate-400">
                                    {colIndexToLetter(colIdx)}
                                  </span>
                                  <span>{col.name}</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowQuickFilters(true);
                                      setOpenFilterCol((prev) =>
                                        prev === col.name ? null : col.name
                                      );
                                    }}
                                    title={`Filtrar ${col.name}`}
                                    aria-label={`Filtrar columna ${col.name}`}
                                    className={`p-1 rounded transition-colors cursor-pointer ${
                                      hasFilter || isSorted
                                        ? 'text-blue-700 bg-blue-100/80'
                                        : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200/60'
                                    }`}
                                  >
                                    <Filter className="w-3 h-3" />
                                  </button>
                                </div>
                              </th>
                            );
                          })}
                          {calculatedCols.map((calc, calcIdx) => {
                            const letter = colIndexToLetter(
                              activeTableMeta.columns.length + calcIdx
                            );
                            const isEditingThis =
                              showFormulaBar && editingFormulaId === calc.id;
                            const hasFilter = isColumnFilterActive(
                              columnFilters[calc.column_name]
                            );
                            const isSorted = sortConfig?.colName === calc.column_name;
                            return (
                              <th
                                key={`calc_${calc.id}`}
                                className={`px-4 py-2.5 whitespace-nowrap ${
                                  isEditingThis
                                    ? 'bg-emerald-100/80 text-emerald-950'
                                    : 'bg-emerald-50/50 text-emerald-900'
                                }`}
                                title={`Fórmula: ${calc.formula}`}
                              >
                                <div className="inline-flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-emerald-700/70">
                                    {letter}
                                  </span>
                                  <span className="font-mono text-[11px] text-emerald-700">
                                    fx
                                  </span>
                                  <span>
                                    {isEditingThis
                                      ? formulaColName.trim() || calc.column_name
                                      : calc.column_name}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowQuickFilters(true);
                                      setOpenFilterCol((prev) =>
                                        prev === calc.column_name ? null : calc.column_name
                                      );
                                    }}
                                    title={`Filtrar ${calc.column_name}`}
                                    aria-label={`Filtrar columna calculada ${calc.column_name}`}
                                    className={`p-0.5 rounded transition-colors cursor-pointer ${
                                      hasFilter || isSorted
                                        ? 'text-blue-700 bg-blue-100'
                                        : 'text-emerald-700/60 hover:text-emerald-900 hover:bg-emerald-100'
                                    }`}
                                  >
                                    <Filter className="w-3 h-3" />
                                  </button>
                                  {(canWrite || canSchema) && (
                                    <span className="inline-flex items-center gap-0.5 ml-0.5">
                                      <button
                                        type="button"
                                        onClick={() => openEditFormulaBar(calc)}
                                        title="Editar fórmula"
                                        aria-label={`Editar cálculo ${calc.column_name}`}
                                        className="p-0.5 rounded text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                                      >
                                        <Pencil className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteFormula(calc)}
                                        title="Eliminar columna calculada"
                                        aria-label={`Eliminar cálculo ${calc.column_name}`}
                                        className="p-0.5 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    </span>
                                  )}
                                </div>
                              </th>
                            );
                          })}
                          {showFormulaBar && editingFormulaId === null && (
                            <th className="px-4 py-2.5 whitespace-nowrap bg-emerald-100/70 text-emerald-950">
                              <span className="font-mono text-[11px] text-emerald-700/80 mr-1.5">
                                {colIndexToLetter(
                                  activeTableMeta.columns.length + calculatedCols.length
                                )}
                              </span>
                              <span className="font-mono text-[11px] text-emerald-800 mr-1">
                                fx
                              </span>
                              <span>{formulaColName.trim() || 'nueva_columna'}</span>
                            </th>
                          )}
                          {canWrite && (
                            <th className="px-4 py-2.5 text-right whitespace-nowrap">Acciones</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {visibleRowIndices.map((idx) => {
                          const row = rows[idx];
                          const excelRowNum = idx + 1;
                          const pkCol = activeTableMeta.columns.find((c) => c.pk)?.name ?? 'id';
                          const rowId = Number(row[pkCol]);
                          const highlightPalette = [
                            'bg-blue-50/80 ring-2 ring-inset ring-blue-500',
                            'bg-emerald-50/80 ring-2 ring-inset ring-emerald-500',
                            'bg-amber-50/80 ring-2 ring-inset ring-amber-500',
                            'bg-violet-50/80 ring-2 ring-inset ring-violet-500',
                          ];
                          return (
                            <tr
                              key={rowId || idx}
                              className="hover:bg-slate-50/80 transition-colors"
                            >
                              <td
                                onClick={() => {
                                  if (showFormulaBar && formulaCellMode === 'relative') {
                                    setFormulaBaseRow(excelRowNum);
                                  }
                                }}
                                title={
                                  showFormulaBar
                                    ? `Fila ${excelRowNum} (clic para establecer como fila base)`
                                    : `Fila ${excelRowNum}`
                                }
                                className={`w-11 px-2.5 py-2.5 text-center font-mono text-xs tabular-nums border-r border-slate-200 select-none ${
                                  showFormulaBar &&
                                  formulaCellMode === 'relative' &&
                                  formulaBaseRow === excelRowNum
                                    ? 'bg-emerald-100 text-emerald-900 font-semibold cursor-pointer'
                                    : showFormulaBar
                                      ? 'bg-slate-50/80 text-slate-500 hover:bg-slate-100 cursor-pointer'
                                      : 'bg-slate-50/60 text-slate-400'
                                }`}
                              >
                                {excelRowNum}
                              </td>
                              {activeTableMeta.columns.map((col, colIdx) => {
                                const val = row[col.name];
                                const isNumeric =
                                  col.pk ||
                                  col.type.toUpperCase().includes('INT') ||
                                  col.type.toUpperCase().includes('REAL');
                                const hlColor = highlightedCellsMap.get(
                                  `${colIdx}:${excelRowNum}`
                                );
                                const canPickCell =
                                  showFormulaBar && colIdx < editableGridColNames.length;
                                const cellCoord = formatCellCoord(colIdx, excelRowNum);
                                return (
                                  <td
                                    key={col.name}
                                    onClick={(e) => {
                                      if (canPickCell) {
                                        handleCellClickInFormulaMode(
                                          colIdx,
                                          excelRowNum,
                                          e.shiftKey
                                        );
                                      }
                                    }}
                                    className={`px-4 py-2.5 max-w-[240px] truncate transition-colors ${
                                      isNumeric
                                        ? 'font-mono text-xs tabular-nums text-slate-800'
                                        : 'text-slate-800'
                                    } ${
                                      hlColor !== undefined
                                        ? highlightPalette[hlColor % highlightPalette.length]
                                        : ''
                                    } ${
                                      canPickCell
                                        ? 'cursor-cell hover:bg-blue-50/50'
                                        : ''
                                    }`}
                                    title={
                                      canPickCell
                                        ? `Celda ${cellCoord} · ${val === null || val === undefined ? 'NULL' : String(val)} (clic para insertar en fórmula)`
                                        : val === null || val === undefined
                                          ? ''
                                          : String(val)
                                    }
                                  >
                                    {val === null || val === undefined ? (
                                      <span className="text-slate-400 italic text-xs">NULL</span>
                                    ) : (
                                      String(val)
                                    )}
                                  </td>
                                );
                              })}
                              {calculatedCols.map((calc, calcIdx) => {
                                const colIdx = activeTableMeta.columns.length + calcIdx;
                                const cell = evaluatedData.calcResults[idx]?.[calc.column_name];
                                const isError = Boolean(cell?.error);
                                const isEditingThis =
                                  showFormulaBar && editingFormulaId === calc.id;
                                const hlColor = highlightedCellsMap.get(
                                  `${colIdx}:${excelRowNum}`
                                );
                                const canPickCell =
                                  showFormulaBar && colIdx < editableGridColNames.length;
                                const cellCoord = formatCellCoord(colIdx, excelRowNum);
                                return (
                                  <td
                                    key={`val_${calc.id}`}
                                    onClick={(e) => {
                                      if (canPickCell) {
                                        handleCellClickInFormulaMode(
                                          colIdx,
                                          excelRowNum,
                                          e.shiftKey
                                        );
                                      }
                                    }}
                                    title={
                                      canPickCell
                                        ? `Celda ${cellCoord} (${calc.column_name}) · ${cell?.display ?? '—'}`
                                        : `${calc.formula} → ${cell?.display ?? '—'}`
                                    }
                                    className={`px-4 py-2.5 whitespace-nowrap font-mono text-xs tabular-nums ${
                                      isEditingThis ? 'bg-emerald-100/50' : 'bg-emerald-50/25'
                                    } ${
                                      isError
                                        ? 'text-red-600'
                                        : calc.format === 'text'
                                          ? 'text-slate-800'
                                          : 'text-emerald-900 font-medium'
                                    } ${
                                      hlColor !== undefined
                                        ? highlightPalette[hlColor % highlightPalette.length]
                                        : ''
                                    } ${canPickCell ? 'cursor-cell hover:bg-emerald-100/60' : ''}`}
                                  >
                                    {cell?.display ?? '—'}
                                  </td>
                                );
                              })}
                              {showFormulaBar && editingFormulaId === null && (
                                <td
                                  className={`px-4 py-2.5 whitespace-nowrap bg-emerald-100/40 font-mono text-xs tabular-nums ${
                                    evaluatedData.draftResults[idx]?.error
                                      ? 'text-red-600'
                                      : 'text-emerald-950 font-semibold'
                                  }`}
                                >
                                  {evaluatedData.draftResults[idx]?.display ?? '—'}
                                </td>
                              )}
                              {canWrite && (
                                <td className="px-4 py-2 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => openEditRowModal(row)}
                                      title="Editar registro"
                                      aria-label="Editar registro"
                                      className="p-1.5 rounded-md text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition-colors cursor-pointer"
                                    >
                                      <Pencil className="w-4 h-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDeleteRowId(rowId)}
                                      title="Eliminar registro"
                                      aria-label="Eliminar registro"
                                      className="p-1.5 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>

                      {showTotalsRow && visibleRowIndices.length > 0 && (
                        <tfoot>
                          <tr className="border-t-2 border-slate-300 bg-slate-100/80 text-xs">
                            <td className="w-11 px-2.5 py-2 text-center font-mono font-semibold text-slate-500 border-r border-slate-200">
                              Σ
                            </td>
                            {activeTableMeta.columns.map((col) => {
                              const isNum =
                                !col.pk &&
                                (col.type.toUpperCase().includes('INT') ||
                                  col.type.toUpperCase().includes('REAL'));
                              const op = getColumnSummaryOp(col.name, false, isNum, col.pk);
                              const summary = computeColumnSummary(
                                visibleRowIndices.map((origIdx) => rows[origIdx][col.name]),
                                op
                              );
                              return (
                                <td key={`tot_${col.name}`} className="px-4 py-2 whitespace-nowrap">
                                  <div className="flex flex-col gap-1">
                                    <select
                                      aria-label={`Cálculo total de ${col.name}`}
                                      value={op}
                                      onChange={(e) =>
                                        setColumnSummaryOps((prev) => ({
                                          ...prev,
                                          [col.name]: e.target.value as SummaryOp,
                                        }))
                                      }
                                      className="h-6 px-1.5 rounded border border-slate-300 bg-white text-[11px] text-slate-600 focus:outline-none focus:border-blue-600"
                                    >
                                      {Object.entries(SUMMARY_OP_LABELS).map(([k, lbl]) => (
                                        <option key={k} value={k}>
                                          {lbl}
                                        </option>
                                      ))}
                                    </select>
                                    {op !== 'none' && (
                                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                                        {summary.display}
                                      </span>
                                    )}
                                  </div>
                                </td>
                              );
                            })}
                            {calculatedCols.map((calc) => {
                              const key = `calc:${calc.column_name}`;
                              const op = getColumnSummaryOp(
                                key,
                                calc.format !== 'text',
                                false,
                                false
                              );
                              const summary = computeColumnSummary(
                                visibleRowIndices.map(
                                  (origIdx) => evaluatedData.calcResults[origIdx]?.[calc.column_name]?.raw
                                ),
                                op
                              );
                              const formattedTotal =
                                op !== 'none' && summary.raw !== null && op !== 'count' && op !== 'counta'
                                  ? formatFormulaResult(summary.raw, calc.format, calc.decimals)
                                  : summary.display;
                              return (
                                <td
                                  key={`tot_calc_${calc.id}`}
                                  className="px-4 py-2 whitespace-nowrap bg-emerald-50/60"
                                >
                                  <div className="flex flex-col gap-1">
                                    <select
                                      aria-label={`Cálculo total de ${calc.column_name}`}
                                      value={op}
                                      onChange={(e) =>
                                        setColumnSummaryOps((prev) => ({
                                          ...prev,
                                          [key]: e.target.value as SummaryOp,
                                        }))
                                      }
                                      className="h-6 px-1.5 rounded border border-emerald-300 bg-white text-[11px] text-emerald-800 focus:outline-none focus:border-emerald-600"
                                    >
                                      {Object.entries(SUMMARY_OP_LABELS).map(([k, lbl]) => (
                                        <option key={k} value={k}>
                                          {lbl}
                                        </option>
                                      ))}
                                    </select>
                                    {op !== 'none' && (
                                      <span className="font-mono font-semibold tabular-nums text-emerald-950">
                                        {formattedTotal}
                                      </span>
                                    )}
                                  </div>
                                </td>
                              );
                            })}
                            {showFormulaBar && editingFormulaId === null && (
                              <td className="px-4 py-2 whitespace-nowrap bg-emerald-100/50 font-mono font-semibold tabular-nums text-emerald-900">
                                {formulaFormat !== 'text'
                                  ? formatFormulaResult(
                                      computeColumnSummary(
                                        visibleRowIndices.map(
                                          (origIdx) => evaluatedData.draftResults[origIdx]?.raw
                                        ),
                                        'sum'
                                      ).raw ?? 0,
                                      formulaFormat,
                                      formulaDecimals
                                    )
                                  : ''}
                              </td>
                            )}
                            {canWrite && <td className="px-4 py-2" />}
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                )}
              </div>
            )
          ) : subView === 'sql' ? (
            /* Consola SQL */
            <div className="p-5 space-y-5">
              <form onSubmit={handleRunSql} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="sql-editor" className="text-sm font-medium text-slate-800">
                    Consulta SQL (solo lectura SELECT)
                  </label>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {tables.slice(0, 4).map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() =>
                          setSqlQuery(`SELECT * FROM ${t.name} ORDER BY id DESC LIMIT 25;`)
                        }
                        className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-mono cursor-pointer"
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>

                <textarea
                  id="sql-editor"
                  rows={4}
                  value={sqlQuery}
                  onChange={(e) => setSqlQuery(e.target.value)}
                  placeholder="SELECT * FROM tu_tabla ORDER BY id DESC LIMIT 25;"
                  className="w-full rounded-lg border border-slate-300 bg-slate-950 text-slate-100 font-mono text-xs p-3.5 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                  spellCheck={false}
                />

                <div className="flex items-center justify-between gap-4">
                  <p className="text-xs text-slate-500">
                    Por seguridad, las tablas internas de autenticación y sesiones no están
                    expuestas en la consola SQL.
                  </p>
                  <button
                    type="submit"
                    disabled={runningSql}
                    className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{runningSql ? 'Ejecutando...' : 'Ejecutar consulta'}</span>
                  </button>
                </div>
              </form>

              {sqlResult && (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span className="tabular-nums font-medium">
                      {sqlResult.rowCount} resultado(s)
                    </span>
                    <span className="font-mono tabular-nums">{sqlResult.durationMs} ms</span>
                  </div>
                  {sqlResult.rows.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500">
                      La consulta se ejecutó correctamente pero no devolvió filas.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-600">
                            {sqlResult.columns.map((col) => (
                              <th key={col} className="px-4 py-2 font-mono whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {sqlResult.rows.map((r, i) => (
                            <tr key={i} className="hover:bg-slate-50">
                              {sqlResult.columns.map((col) => (
                                <td
                                  key={col}
                                  className="px-4 py-2 font-mono text-slate-800 whitespace-nowrap"
                                >
                                  {r[col] === null || r[col] === undefined ? 'NULL' : String(r[col])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <SqlBackupPanel
              token={token}
              user={user}
              onBackupCompleted={() => loadTables()}
            />
          )}
        </div>
      </div>

      {/* Modal crear / editar registro */}
      {rowModalMode && activeTableMeta && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {rowModalMode === 'create'
                  ? `Nuevo registro en ${activeTableMeta.name}`
                  : `Editar registro #${editingRowId}`}
              </h3>
              <button
                type="button"
                onClick={() => setRowModalMode(null)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveRow} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {activeTableMeta.columns
                .filter((col) => !col.pk && !(rowModalMode === 'create' && col.name === 'created_at'))
                .map((col) => (
                  <div key={col.name}>
                    <label className="block text-sm font-medium text-slate-800 mb-1">
                      <span>{col.name}</span>
                      <span className="ml-2 font-mono text-xs text-slate-400">{col.type}</span>
                      {col.notnull && <span className="ml-1 text-red-600">*</span>}
                    </label>
                    <input
                      type={
                        col.type.toUpperCase().includes('INT') ||
                        col.type.toUpperCase().includes('REAL')
                          ? 'number'
                          : 'text'
                      }
                      step={col.type.toUpperCase().includes('REAL') ? 'any' : undefined}
                      required={col.notnull}
                      value={rowForm[col.name] ?? ''}
                      onChange={(e) =>
                        setRowForm((prev) => ({ ...prev, [col.name]: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                ))}
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setRowModalMode(null)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingRow}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {savingRow ? 'Guardando...' : 'Guardar registro'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal confirmar eliminación de fila */}
      {deleteRowId !== null && activeTableMeta && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg p-6">
            <h3 className="text-base font-semibold text-slate-900">Eliminar registro</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Deseas eliminar permanentemente el registro{' '}
              <span className="font-mono font-medium">#{deleteRowId}</span> de la tabla{' '}
              <span className="font-mono font-medium">{activeTableMeta.name}</span>?
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteRowId(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDeleteRow}
                className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer"
              >
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal confirmar eliminación de tabla */}
      {confirmDropTable && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg p-6">
            <h3 className="text-base font-semibold text-slate-900">Eliminar tabla</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Deseas eliminar la tabla{' '}
              <span className="font-mono font-semibold text-slate-900">{confirmDropTable}</span> y
              todos sus registros? Esta acción no se puede deshacer.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmDropTable(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDropTable}
                className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer"
              >
                Eliminar tabla
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal confirmar eliminación múltiple de tablas */}
      {confirmBulkDropTables && confirmBulkDropTables.length > 0 && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg p-6">
            <h3 className="text-base font-semibold text-slate-900">
              Eliminar {confirmBulkDropTables.length}{' '}
              {confirmBulkDropTables.length === 1 ? 'tabla' : 'tablas'}
            </h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Deseas eliminar permanentemente las siguientes tablas y todos sus registros? Esta
              acción no se puede deshacer.
            </p>
            <div className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
              <ul className="space-y-1 text-xs font-mono text-slate-800">
                {confirmBulkDropTables.map((name) => (
                  <li key={name}>· {name}</li>
                ))}
              </ul>
            </div>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={bulkDroppingTables}
                onClick={() => setConfirmBulkDropTables(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={bulkDroppingTables}
                onClick={handleBulkDropTables}
                className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
              >
                {bulkDroppingTables
                  ? 'Eliminando...'
                  : `Eliminar (${confirmBulkDropTables.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal añadir columna */}
      {showAddColumn && activeTableMeta && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Añadir columna a {activeTableMeta.name}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddColumn(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddColumn} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">
                  Nombre de la columna
                </label>
                <input
                  type="text"
                  required
                  pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                  value={addColName}
                  onChange={(e) => setAddColName(e.target.value)}
                  placeholder="ej. telefono_contacto"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1">Tipo de dato</label>
                <select
                  value={addColType}
                  onChange={(e) => setAddColType(e.target.value as ColumnDraft['type'])}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                >
                  <option value="TEXT">TEXT (Texto)</option>
                  <option value="INTEGER">INTEGER (Entero)</option>
                  <option value="REAL">REAL (Decimal)</option>
                  <option value="BOOLEAN">BOOLEAN (Booleano)</option>
                  <option value="DATETIME">DATETIME (Fecha/Hora)</option>
                </select>
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAddColumn(false)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={addingColumn}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {addingColumn ? 'Añadiendo...' : 'Añadir columna'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal editar tabla existente */}
      {showEditTable && editingTableTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Editar tabla: <span className="font-mono">{editingTableTarget.name}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Renombra la tabla, cambia tipos, reordena o edita columnas, añade nuevas o elimina
                  las que no necesites conservando los datos existentes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowEditTable(false);
                  setEditingTableTarget(null);
                  setEditTableError(null);
                }}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={handleSaveTableEdit}
              className="p-6 space-y-5 max-h-[80vh] overflow-y-auto"
            >
              {editTableError && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  <span>{editTableError}</span>
                  <button
                    type="button"
                    onClick={() => setEditTableError(null)}
                    className="p-0.5 text-red-700 hover:text-red-900 cursor-pointer"
                    aria-label="Cerrar error"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1.5">
                  Nombre de la tabla
                </label>
                <input
                  type="text"
                  required
                  pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                  value={editTableName}
                  onChange={(e) => setEditTableName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-slate-800">
                    Columnas ({editColumns.length + 1} incluyendo clave primaria)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditColumns((prev) => [
                        ...prev,
                        { name: '', type: 'TEXT', required: false, unique: false },
                      ])
                    }
                    className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Añadir columna</span>
                  </button>
                </div>

                {/* Clave primaria protegida */}
                <div className="grid grid-cols-12 gap-2 items-center px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                  <span className="col-span-4 font-mono font-semibold text-slate-700">
                    {editingTableTarget.columns.find((c) => c.pk)?.name ?? 'id'}
                  </span>
                  <span className="col-span-3 font-mono">INTEGER PK</span>
                  <span className="col-span-5 text-right">Autoincremental protegida</span>
                </div>

                {editColumns.map((col, index) => (
                  <div key={index} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      required
                      pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                      placeholder="nombre_columna"
                      value={col.name}
                      onChange={(e) =>
                        setEditColumns((prev) =>
                          prev.map((c, i) => (i === index ? { ...c, name: e.target.value } : c))
                        )
                      }
                      className="col-span-4 h-9 px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                    />
                    <select
                      value={col.type}
                      onChange={(e) =>
                        setEditColumns((prev) =>
                          prev.map((c, i) =>
                            i === index
                              ? { ...c, type: e.target.value as ColumnDraft['type'] }
                              : c
                          )
                        )
                      }
                      className="col-span-2 h-9 px-2 rounded-lg border border-slate-300 text-xs text-slate-800 bg-white"
                    >
                      <option value="TEXT">TEXT</option>
                      <option value="INTEGER">INTEGER</option>
                      <option value="REAL">REAL</option>
                      <option value="BOOLEAN">BOOLEAN</option>
                      <option value="DATETIME">DATETIME</option>
                    </select>
                    <label className="col-span-2 flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={col.required}
                        onChange={(e) =>
                          setEditColumns((prev) =>
                            prev.map((c, i) =>
                              i === index ? { ...c, required: e.target.checked } : c
                            )
                          )
                        }
                        className="rounded border-slate-300 text-blue-700"
                      />
                      <span>Oblig.</span>
                    </label>
                    <label className="col-span-2 flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={col.unique}
                        onChange={(e) =>
                          setEditColumns((prev) =>
                            prev.map((c, i) =>
                              i === index ? { ...c, unique: e.target.checked } : c
                            )
                          )
                        }
                        className="rounded border-slate-300 text-blue-700"
                      />
                      <span>Único</span>
                    </label>
                    <div className="col-span-2 flex items-center justify-end gap-0.5">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => moveEditColumn(index, -1)}
                        aria-label="Subir columna"
                        title="Subir columna"
                        className="h-8 w-7 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={index === editColumns.length - 1}
                        onClick={() => moveEditColumn(index, 1)}
                        aria-label="Bajar columna"
                        title="Bajar columna"
                        className="h-8 w-7 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={editColumns.length <= 1}
                        onClick={() =>
                          setEditColumns((prev) => prev.filter((_, i) => i !== index))
                        }
                        aria-label="Eliminar columna"
                        title={
                          editColumns.length <= 1
                            ? 'Debe permanecer al menos una columna de datos'
                            : 'Eliminar columna'
                        }
                        className="h-8 w-7 flex items-center justify-center rounded text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowEditTable(false);
                    setEditingTableTarget(null);
                    setEditTableError(null);
                  }}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingTableEdit}
                  className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                >
                  {savingTableEdit ? 'Guardando cambios...' : 'Guardar cambios de tabla'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal insertar nueva tabla (Visual / CSV / SQL) */}
      {showCreateTable && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Insertar nueva tabla</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Diseña columnas manualmente, importa un archivo CSV o pega una sentencia CREATE
                  TABLE.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateTable(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 pt-4 space-y-3">
              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setCreateTab('visual');
                  }}
                  className={`h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    createTab === 'visual'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Diseñador visual
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setCreateTab('csv');
                  }}
                  className={`h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    createTab === 'csv'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Importar CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setCreateTab('sql');
                  }}
                  className={`h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    createTab === 'sql'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sentencia SQL
                </button>
              </div>
              {error && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    className="text-red-700 hover:text-red-900 p-0.5 cursor-pointer"
                    aria-label="Cerrar error"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {createTab === 'visual' && (
              <form
                onSubmit={handleCreateVisualTable}
                className="p-6 space-y-5 max-h-[75vh] overflow-y-auto"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-medium text-slate-600">
                      Plantillas rápidas:
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {Object.entries(TABLE_PRESETS).map(([key, preset]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setNewTableName(preset.tableName);
                            setNewColumns(preset.columns.map((c) => ({ ...c })));
                          }}
                          className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 capitalize cursor-pointer"
                        >
                          {key}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Nombre de la tabla
                  </label>
                  <input
                    type="text"
                    required
                    pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                    value={newTableName}
                    onChange={(e) => setNewTableName(e.target.value)}
                    placeholder="ej. facturas_ventas"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />

                  <p className="mt-1 text-xs text-slate-500">
                    La clave primaria <span className="font-mono">id (INTEGER AUTOINCREMENT)</span>{' '}
                    se crea automáticamente.
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-slate-800">Columnas</span>
                    <button
                      type="button"
                      onClick={() =>
                        setNewColumns((prev) => [
                          ...prev,
                          { name: '', type: 'TEXT', required: false, unique: false },
                        ])
                      }
                      className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Añadir columna</span>
                    </button>
                  </div>

                  {newColumns.map((col, index) => (
                    <div key={index} className="grid grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        required
                        pattern="^[a-zA-Z_][a-zA-Z0-9_]*$"
                        placeholder="nombre_columna"
                        value={col.name}
                        onChange={(e) =>
                          setNewColumns((prev) =>
                            prev.map((c, i) => (i === index ? { ...c, name: e.target.value } : c))
                          )
                        }
                        className="col-span-4 h-9 px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                      />
                      <select
                        value={col.type}
                        onChange={(e) =>
                          setNewColumns((prev) =>
                            prev.map((c, i) =>
                              i === index
                                ? { ...c, type: e.target.value as ColumnDraft['type'] }
                                : c
                            )
                          )
                        }
                        className="col-span-3 h-9 px-2 rounded-lg border border-slate-300 text-xs text-slate-800 bg-white"
                      >
                        <option value="TEXT">TEXT</option>
                        <option value="INTEGER">INTEGER</option>
                        <option value="REAL">REAL</option>
                        <option value="BOOLEAN">BOOLEAN</option>
                        <option value="DATETIME">DATETIME</option>
                      </select>
                      <label className="col-span-2 flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={col.required}
                          onChange={(e) =>
                            setNewColumns((prev) =>
                              prev.map((c, i) =>
                                i === index ? { ...c, required: e.target.checked } : c
                              )
                            )
                          }
                          className="rounded border-slate-300 text-blue-700"
                        />
                        <span>Oblig.</span>
                      </label>
                      <label className="col-span-2 flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={col.unique}
                          onChange={(e) =>
                            setNewColumns((prev) =>
                              prev.map((c, i) =>
                                i === index ? { ...c, unique: e.target.checked } : c
                              )
                            )
                          }
                          className="rounded border-slate-300 text-blue-700"
                        />
                        <span>Único</span>
                      </label>
                      <button
                        type="button"
                        disabled={newColumns.length <= 1}
                        onClick={() =>
                          setNewColumns((prev) => prev.filter((_, i) => i !== index))
                        }
                        aria-label="Quitar columna"
                        className="col-span-1 h-9 flex items-center justify-center text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCreateTable(false)}
                    className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creatingTable}
                    className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {creatingTable ? 'Insertando tabla...' : 'Insertar tabla'}
                  </button>
                </div>
              </form>
            )}

            {createTab === 'csv' && (
              <form
                onSubmit={handleCreateFromCsv}
                className="p-6 space-y-4 max-h-[75vh] overflow-y-auto"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                  <div>
                    <label className="block text-sm font-medium text-slate-800 mb-1.5">
                      Nombre de la tabla destino
                    </label>
                    <input
                      type="text"
                      required
                      value={csvTableName}
                      onChange={(e) => {
                        setError(null);
                        setCsvTableName(e.target.value);
                      }}
                      placeholder="ej. catálogo_productos"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm text-slate-900"
                    />
                    {csvTableName.trim() !== '' &&
                      sanitizeIdentifier(csvTableName, 'datos_importados') !==
                        csvTableName.trim() && (
                        <p className="mt-1 text-[11px] text-slate-500">
                          Se guardará como{' '}
                          <span className="font-mono text-slate-700 font-medium">
                            {sanitizeIdentifier(csvTableName, 'datos_importados')}
                          </span>
                        </p>
                      )}
                  </div>
                  <div className="sm:pt-6">
                    <label className="h-10 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-2 cursor-pointer">
                      <Upload className="w-4 h-4" />
                      <span>Cargar archivo .csv</span>
                      <input
                        type="file"
                        accept=".csv,.txt,text/csv,text/plain"
                        onChange={handleCsvFileUpload}
                        className="sr-only"
                      />
                    </label>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Soporta acentos, ñ y símbolos especiales (UTF-8 y Windows-1252 / Excel).
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Contenido CSV (primera fila = columnas)
                  </label>
                  <textarea
                    rows={5}
                    required
                    value={csvText}
                    onChange={(e) => {
                      setError(null);
                      setCsvEncoding(null);
                      setCsvText(e.target.value);
                    }}
                    className="w-full rounded-lg border border-slate-300 font-mono text-xs p-3 text-slate-900"
                    spellCheck={false}
                  />
                </div>

                {csvPreview.columns.length > 0 && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-medium text-slate-900">
                        <FileSpreadsheet className="w-4 h-4 text-blue-700" />
                        <span className="tabular-nums">
                          Detectadas {csvPreview.columns.length} columnas y {csvPreview.rows.length}{' '}
                          filas para importar
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        {csvEncoding && (
                          <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-slate-700">
                            {csvEncoding}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-slate-700">
                          Separador:{' '}
                          {csvPreview.delimiter === ';'
                            ? 'punto y coma (;)'
                            : csvPreview.delimiter === '\t'
                              ? 'tabulación'
                              : csvPreview.delimiter === '|'
                                ? 'barra (|)'
                                : 'coma (,)'}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {csvPreview.columnMappings.map((m) => (
                        <span
                          key={m.mapped}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-slate-700"
                        >
                          {m.original !== m.mapped && (
                            <>
                              <span className="text-slate-500">{m.original}</span>
                              <span className="text-slate-400">→</span>
                            </>
                          )}
                          <span className="font-semibold text-slate-900">{m.mapped}</span>
                          <span className="text-slate-400">({m.type})</span>
                        </span>
                      ))}
                    </div>

                    {csvPreview.rows.length > 0 && (
                      <div className="overflow-x-auto border border-slate-200 rounded bg-white">
                        <table className="w-full text-left border-collapse text-[11px]">
                          <thead>
                            <tr className="bg-slate-100 border-b border-slate-200">
                              {csvPreview.columns.map((c) => (
                                <th
                                  key={c.name}
                                  className="px-2.5 py-1.5 font-mono font-semibold text-slate-700 whitespace-nowrap"
                                >
                                  {c.name}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {csvPreview.rows.slice(0, 3).map((r, rIdx) => (
                              <tr key={rIdx}>
                                {csvPreview.columns.map((c) => {
                                  const cell = r[c.name];
                                  return (
                                    <td
                                      key={c.name}
                                      className="px-2.5 py-1.5 text-slate-800 whitespace-nowrap max-w-[180px] truncate tabular-nums"
                                      title={cell === null ? '' : String(cell)}
                                    >
                                      {cell === null ? (
                                        <span className="text-slate-400">NULL</span>
                                      ) : (
                                        String(cell)
                                      )}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCreateTable(false)}
                    className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creatingTable}
                    className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {creatingTable ? 'Importando...' : 'Crear tabla e importar filas'}
                  </button>
                </div>
              </form>
            )}

            {createTab === 'sql' && (
              <form
                onSubmit={handleCreateFromSql}
                className="p-6 space-y-4 max-h-[75vh] overflow-y-auto"
              >
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Sentencia CREATE TABLE (MySQL, PostgreSQL o SQLite)
                  </label>
                  <textarea
                    rows={8}
                    required
                    value={createSqlText}
                    onChange={(e) => setCreateSqlText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-slate-950 text-slate-100 font-mono text-xs p-3.5"
                    spellCheck={false}
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    La clave primaria <span className="font-mono">id</span> y los tipos de columna
                    se validan y adaptan de forma segura automáticamente.
                  </p>
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCreateTable(false)}
                    className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creatingTable}
                    className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {creatingTable ? 'Creando...' : 'Ejecutar CREATE TABLE'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
