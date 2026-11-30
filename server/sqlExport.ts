import crypto from 'node:crypto';
import { db, getApplicationTables, INTERNAL_TABLES, isValidIdentifier } from './db.ts';
import {
  evaluateExcelFormula,
  type TableCalculatedColumn,
} from '../src/lib/excelFormula.ts';

export type SqlBackupDialect = 'sqlite' | 'mysql' | 'pgsql';
export type SqlBackupScope = 'full' | 'business';

export interface SqlBackupOptions {
  dialect: SqlBackupDialect;
  scope: SqlBackupScope;
  tables?: string[];
  includeSchema?: boolean;
  includeData?: boolean;
  includeDrop?: boolean;
  wrapTransaction?: boolean;
  exportedBy?: string;
  databaseName?: string;
  includeCreateDatabase?: boolean;
}

export interface SqlBackupResult {
  sql: string;
  filename: string;
  dialect: SqlBackupDialect;
  scope: SqlBackupScope;
  tablesExported: string[];
  totalRows: number;
  byteSize: number;
  sha256: string;
  generatedAt: string;
}

export const INTERNAL_BACKUP_TABLE_ORDER = [
  'roles',
  'permissions',
  'role_permissions',
  'users',
  'sessions',
  'password_reset_tokens',
  'password_reset_requests',
  'system_settings',
  'dashboard_widgets',
  'share_links',
  'table_calculated_columns',
  'saved_reports',
  'claim_forms',
  'claim_form_responses',
  'audit_logs',
] as const;

const SESSION_SCHEMA_ONLY_TABLES = new Set(['sessions', 'password_reset_tokens']);

interface PragmaColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface PragmaForeignKey {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string;
  on_update: string;
  on_delete: string;
}

function quoteForDialect(ident: string, dialect: SqlBackupDialect): string {
  if (!isValidIdentifier(ident)) {
    throw new Error(`Identificador SQL inválido: ${ident}`);
  }
  return dialect === 'mysql' ? `\`${ident}\`` : `"${ident}"`;
}

function escapeSqlLiteral(value: unknown, dialect: SqlBackupDialect): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'boolean') {
    if (dialect === 'pgsql') return value ? 'TRUE' : 'FALSE';
    return value ? '1' : '0';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  if (typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const hex = Buffer.from(value).toString('hex');
    return dialect === 'pgsql' ? `'\\x${hex}'::bytea` : `X'${hex}'`;
  }

  const str = String(value);
  if (dialect === 'mysql') {
    const escaped = str
      .replace(/\\/g, '\\\\')
      .replace(/\0/g, '\\0')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t')
      .replace(/'/g, "''");
    return `'${escaped}'`;
  }

  if (dialect === 'pgsql') {
    if (/[\n\r\t\\]/.test(str)) {
      const escaped = str
        .replace(/\\/g, '\\\\')
        .replace(/\0/g, '')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t')
        .replace(/'/g, "''");
      return `E'${escaped}'`;
    }
    return `'${str.replace(/\0/g, '').replace(/'/g, "''")}'`;
  }

  // SQLite standard string literal (supports embedded newlines cleanly, char(0) excluded)
  return `'${str.replace(/\0/g, '').replace(/'/g, "''")}'`;
}

function getUniqueSingleColumns(tableName: string): Set<string> {
  const safeName = quoteForDialect(tableName, 'sqlite');
  const uniqueCols = new Set<string>();
  const indexes = db.prepare(`PRAGMA index_list(${safeName})`).all() as {
    name: string;
    unique: number;
    origin?: string;
  }[];
  for (const idx of indexes) {
    if (idx.unique === 1 && idx.origin !== 'pk' && isValidIdentifier(idx.name)) {
      const idxCols = db.prepare(`PRAGMA index_info(${quoteForDialect(idx.name, 'sqlite')})`).all() as {
        name: string;
      }[];
      if (idxCols.length === 1 && idxCols[0].name) {
        uniqueCols.add(idxCols[0].name);
      }
    }
  }
  return uniqueCols;
}

function buildSqliteTableDdl(tableName: string): string[] {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName) as { sql: string | null } | undefined;

  if (!row?.sql) return [];

  let ddl = row.sql.trim();
  ddl = ddl.replace(/^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/i, 'CREATE TABLE IF NOT EXISTS ');
  if (!ddl.endsWith(';')) ddl += ';';

  const statements = [ddl];
  const indexes = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL"
    )
    .all(tableName) as { sql: string }[];

  for (const idx of indexes) {
    let idxSql = idx.sql.trim().replace(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      (_m, uniq) => `CREATE ${uniq ?? ''}INDEX IF NOT EXISTS `
    );
    if (!idxSql.endsWith(';')) idxSql += ';';
    statements.push(idxSql);
  }

  return statements;
}

function mapDefaultClause(
  dflt: string | null,
  dialect: 'mysql' | 'pgsql'
): { clause: string; isTimestampNow: boolean } {
  if (dflt === null || dflt === undefined) {
    return { clause: '', isTimestampNow: false };
  }
  const trimmed = dflt.trim();
  if (/datetime\s*\(\s*'now'\s*\)/i.test(trimmed)) {
    return { clause: 'DEFAULT CURRENT_TIMESTAMP', isTimestampNow: true };
  }
  if (trimmed.toUpperCase() === 'NULL') {
    return { clause: 'DEFAULT NULL', isTimestampNow: false };
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { clause: `DEFAULT ${trimmed}`, isTimestampNow: false };
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return { clause: `DEFAULT ${trimmed}`, isTimestampNow: false };
  }
  if (dialect === 'pgsql' && (trimmed === '0' || trimmed === '1')) {
    return { clause: `DEFAULT ${trimmed}`, isTimestampNow: false };
  }
  return { clause: '', isTimestampNow: false };
}

interface ExportCalculatedColumnSpec {
  meta: TableCalculatedColumn;
  sqlType: 'DOUBLE' | 'TEXT';
  valuesByRowIndex: unknown[]; // aligned with rows in export order
}

function getTableCalculatedColumns(tableName: string): TableCalculatedColumn[] {
  if (INTERNAL_TABLES.has(tableName.toLowerCase())) {
    return [];
  }
  const hasTable = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'table_calculated_columns' LIMIT 1"
    )
    .get();
  if (!hasTable) return [];

  return db
    .prepare(
      `SELECT id, table_name, column_name, formula, format, decimals, base_row, cell_mode, position
       FROM table_calculated_columns
       WHERE table_name = ?
       ORDER BY position ASC, id ASC`
    )
    .all(tableName) as unknown as TableCalculatedColumn[];
}

function buildCalculatedColumnExportData(
  tableName: string,
  realCols: PragmaColumnInfo[],
  rowsInExportOrder: Record<string, unknown>[],
  pkColName: string | null
): ExportCalculatedColumnSpec[] {
  const rawCalcs = getTableCalculatedColumns(tableName);
  if (rawCalcs.length === 0) return [];

  const realColSet = new Set(realCols.map((c) => c.name.toLowerCase()));
  const validCalcs = rawCalcs.filter(
    (c) => isValidIdentifier(c.column_name) && !realColSet.has(c.column_name.toLowerCase())
  );
  if (validCalcs.length === 0) return [];

  // UI grid displays newest rows first (ORDER BY pk DESC), so evaluate Excel row coordinates in that same order
  const evalRows =
    pkColName !== null ? [...rowsInExportOrder].reverse() : [...rowsInExportOrder];
  const mergedEvalRows: Record<string, unknown>[] = evalRows.map((r) => ({ ...r }));
  const realColNames = realCols.map((c) => c.name);

  const specs: ExportCalculatedColumnSpec[] = [];

  for (let cIdx = 0; cIdx < validCalcs.length; cIdx++) {
    const calc = validCalcs[cIdx];
    const gridColumns = [
      ...realColNames,
      ...validCalcs.slice(0, cIdx).map((c) => c.column_name),
    ];
    const baseRow = Number.isFinite(calc.base_row) && calc.base_row >= 1 ? calc.base_row : 1;
    const cellMode = calc.cell_mode === 'fixed' ? 'fixed' : 'relative';

    const evaluatedInEvalOrder: unknown[] = [];
    let hasTextOrBoolValue = calc.format === 'text';

    for (let i = 0; i < mergedEvalRows.length; i++) {
      const res = evaluateExcelFormula(calc.formula, mergedEvalRows[i], mergedEvalRows, {
        gridColumns,
        rowIndex: i + 1,
        baseRow,
        cellMode,
      });

      if (res.error || res.value === null || res.value === undefined || res.value === '') {
        evaluatedInEvalOrder.push(null);
        mergedEvalRows[i][calc.column_name] = null;
      } else if (typeof res.value === 'boolean') {
        hasTextOrBoolValue = true;
        const boolLabel = res.value ? 'Sí' : 'No';
        evaluatedInEvalOrder.push(boolLabel);
        mergedEvalRows[i][calc.column_name] = res.value;
      } else if (typeof res.value === 'number') {
        if (Number.isFinite(res.value)) {
          evaluatedInEvalOrder.push(res.value);
          mergedEvalRows[i][calc.column_name] = res.value;
        } else {
          evaluatedInEvalOrder.push(null);
          mergedEvalRows[i][calc.column_name] = null;
        }
      } else {
        const strVal = String(res.value);
        const asNum = Number(strVal.trim());
        if (calc.format !== 'text' && strVal.trim() !== '' && Number.isFinite(asNum)) {
          evaluatedInEvalOrder.push(asNum);
          mergedEvalRows[i][calc.column_name] = asNum;
        } else {
          hasTextOrBoolValue = true;
          evaluatedInEvalOrder.push(strVal);
          mergedEvalRows[i][calc.column_name] = strVal;
        }
      }
    }

    const valuesByRowIndex =
      pkColName !== null ? [...evaluatedInEvalOrder].reverse() : evaluatedInEvalOrder;

    specs.push({
      meta: calc,
      sqlType: hasTextOrBoolValue ? 'TEXT' : 'DOUBLE',
      valuesByRowIndex,
    });
  }

  return specs;
}

function buildPortableTableDdl(
  tableName: string,
  dialect: 'mysql' | 'pgsql',
  calculatedSpecs: ExportCalculatedColumnSpec[] = []
): string[] {
  const safeSqliteName = quoteForDialect(tableName, 'sqlite');
  const cols = db
    .prepare(`PRAGMA table_info(${safeSqliteName})`)
    .all() as unknown as PragmaColumnInfo[];
  if (cols.length === 0) return [];

  const uniqueCols = getUniqueSingleColumns(tableName);
  const fks = db
    .prepare(`PRAGMA foreign_key_list(${safeSqliteName})`)
    .all() as unknown as PragmaForeignKey[];
  const pkCols = cols
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  const singleAutoPk =
    pkCols.length === 1 &&
    cols.some(
      (c) =>
        c.name === pkCols[0] &&
        c.name.toLowerCase() === 'id' &&
        c.type.toUpperCase().includes('INT')
    );

  const lines: string[] = [];

  for (const col of cols) {
    const qCol = quoteForDialect(col.name, dialect);
    const upperType = (col.type || 'TEXT').toUpperCase();
    const isUnique = uniqueCols.has(col.name);
    const { clause: defaultClause, isTimestampNow } = mapDefaultClause(col.dflt_value, dialect);

    if (singleAutoPk && col.name === pkCols[0]) {
      if (dialect === 'mysql') {
        lines.push(`  ${qCol} BIGINT NOT NULL AUTO_INCREMENT`);
      } else {
        lines.push(`  ${qCol} INTEGER GENERATED BY DEFAULT AS IDENTITY`);
      }
      continue;
    }

    let targetType: string;
    if (isTimestampNow || upperType.includes('DATETIME') || upperType.includes('TIMESTAMP')) {
      targetType = dialect === 'mysql' ? 'DATETIME' : 'TIMESTAMP';
    } else if (upperType.includes('BOOL')) {
      targetType = dialect === 'mysql' ? 'TINYINT(1)' : 'BOOLEAN';
    } else if (upperType.includes('INT')) {
      targetType = dialect === 'mysql' ? 'BIGINT' : 'INTEGER';
    } else if (
      upperType.includes('REAL') ||
      upperType.includes('FLOAT') ||
      upperType.includes('DOUBLE') ||
      upperType.includes('NUMERIC') ||
      upperType.includes('DECIMAL')
    ) {
      targetType = dialect === 'mysql' ? 'DOUBLE' : 'DOUBLE PRECISION';
    } else {
      // MySQL does not allow DEFAULT or UNIQUE key without prefix on TEXT columns
      const needsIndexedVarchar =
        dialect === 'mysql' && (isUnique || pkCols.includes(col.name));
      const needsDefaultVarchar = dialect === 'mysql' && Boolean(defaultClause);
      targetType = needsIndexedVarchar
        ? 'VARCHAR(255)'
        : needsDefaultVarchar
          ? 'VARCHAR(1024)'
          : 'TEXT';
    }

    const parts = [`  ${qCol} ${targetType}`];
    if (col.notnull || pkCols.includes(col.name)) {
      parts.push('NOT NULL');
    }
    if (defaultClause && !(dialect === 'mysql' && targetType === 'TEXT')) {
      parts.push(defaultClause);
    }
    if (isUnique && !pkCols.includes(col.name)) {
      parts.push('UNIQUE');
    }

    lines.push(parts.join(' '));
  }

  for (const spec of calculatedSpecs) {
    const qCalcCol = quoteForDialect(spec.meta.column_name, dialect);
    const colType =
      spec.sqlType === 'TEXT'
        ? 'TEXT'
        : dialect === 'mysql'
          ? 'DOUBLE'
          : 'DOUBLE PRECISION';
    lines.push(`  ${qCalcCol} ${colType} NULL`);
  }

  if (pkCols.length > 0) {
    const quotedPks = pkCols.map((c) => quoteForDialect(c, dialect)).join(', ');
    lines.push(`  PRIMARY KEY (${quotedPks})`);
  }

  // Group multi-column or single-column foreign keys
  const fkGroups = new Map<number, PragmaForeignKey[]>();
  for (const fk of fks) {
    if (!isValidIdentifier(fk.table) || !isValidIdentifier(fk.from) || !isValidIdentifier(fk.to)) {
      continue;
    }
    const list = fkGroups.get(fk.id) ?? [];
    list.push(fk);
    fkGroups.set(fk.id, list);
  }

  for (const fkList of fkGroups.values()) {
    fkList.sort((a, b) => a.seq - b.seq);
    const fromCols = fkList.map((f) => quoteForDialect(f.from, dialect)).join(', ');
    const refTable = quoteForDialect(fkList[0].table, dialect);
    const toCols = fkList.map((f) => quoteForDialect(f.to, dialect)).join(', ');
    const onDelete = fkList[0].on_delete?.toUpperCase();
    const onDeleteClause =
      onDelete && onDelete !== 'NO ACTION' && onDelete !== 'RESTRICT'
        ? ` ON DELETE ${onDelete}`
        : '';
    lines.push(`  FOREIGN KEY (${fromCols}) REFERENCES ${refTable}(${toCols})${onDeleteClause}`);
  }

  const qTable = quoteForDialect(tableName, dialect);
  const suffix =
    dialect === 'mysql'
      ? ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;'
      : ');';

  return [`CREATE TABLE IF NOT EXISTS ${qTable} (\n${lines.join(',\n')}\n${suffix}`];
}

export function resolveBackupTableList(
  scope: SqlBackupScope,
  requestedTables?: string[]
): string[] {
  const existingRows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
    )
    .all() as { name: string }[];
  const existingSet = new Set(existingRows.map((r) => r.name));
  const appTableNames = getApplicationTables().map((t) => t.name);

  let orderedCandidates: string[];
  if (scope === 'full') {
    const internalPresent = INTERNAL_BACKUP_TABLE_ORDER.filter((t) => existingSet.has(t));
    orderedCandidates = [...internalPresent, ...appTableNames];
  } else {
    orderedCandidates = appTableNames;
  }

  if (!requestedTables || requestedTables.length === 0) {
    return orderedCandidates;
  }

  const requestedSet = new Set(
    requestedTables
      .map((t) => String(t).trim())
      .filter((t) => isValidIdentifier(t))
  );

  // Enforce strict scope boundary: business scope can never export INTERNAL_TABLES
  return orderedCandidates.filter((tableName) => {
    if (scope === 'business' && INTERNAL_TABLES.has(tableName.toLowerCase())) {
      return false;
    }
    return requestedSet.has(tableName);
  });
}

export function generateSqlBackup(options: SqlBackupOptions): SqlBackupResult {
  const dialect: SqlBackupDialect =
    options.dialect === 'mysql' || options.dialect === 'pgsql' ? options.dialect : 'sqlite';
  const scope: SqlBackupScope = options.scope === 'full' ? 'full' : 'business';
  const includeSchema = options.includeSchema !== false;
  const includeData = options.includeData !== false;
  const includeDrop = Boolean(options.includeDrop);
  const wrapTransaction = options.wrapTransaction !== false;

  const tablesToExport = resolveBackupTableList(scope, options.tables);
  const generatedAt = new Date().toISOString();
  const stamp = generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `basecore-respaldo-${scope}-${dialect}-${stamp}.sql`;

  const lines: string[] = [
    '-- ============================================================================',
    `-- BaseCore PHP · Respaldo SQL (${dialect.toUpperCase()})`,
    `-- Alcance: ${scope === 'full' ? 'Base de datos completa (sistema + tablas de negocio)' : 'Tablas de negocio'}`,
    `-- Generado: ${generatedAt}`,
    ...(options.exportedBy ? [`-- Exportado por: ${options.exportedBy}`] : []),
    `-- Tablas incluidas (${tablesToExport.length}): ${tablesToExport.join(', ') || 'ninguna'}`,
    '-- ============================================================================',
    '',
  ];

  if (dialect === 'sqlite') {
    lines.push('PRAGMA foreign_keys = OFF;');
  } else if (dialect === 'mysql') {
    lines.push('SET NAMES utf8mb4;');
    if (options.includeCreateDatabase && options.databaseName && isValidIdentifier(options.databaseName)) {
      const qDb = quoteForDialect(options.databaseName, 'mysql');
      lines.push(`CREATE DATABASE IF NOT EXISTS ${qDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
      lines.push(`USE ${qDb};`);
    }
    lines.push('SET FOREIGN_KEY_CHECKS = 0;');
  }

  if (wrapTransaction) {
    if (dialect === 'sqlite') lines.push('BEGIN TRANSACTION;');
    else if (dialect === 'mysql') lines.push('START TRANSACTION;');
    else lines.push('BEGIN;');
  }
  lines.push('');

  if (includeDrop && tablesToExport.length > 0) {
    lines.push('-- Eliminación previa de tablas en orden inverso de dependencias');
    for (const tableName of [...tablesToExport].reverse()) {
      const qTable = quoteForDialect(tableName, dialect);
      lines.push(
        dialect === 'pgsql'
          ? `DROP TABLE IF EXISTS ${qTable} CASCADE;`
          : `DROP TABLE IF EXISTS ${qTable};`
      );
    }
    lines.push('');
  }

  let totalRows = 0;

  for (const tableName of tablesToExport) {
    const qTable = quoteForDialect(tableName, dialect);
    const safeSqlite = quoteForDialect(tableName, 'sqlite');
    lines.push(`-- ----------------------------------------------------------------------------`);
    lines.push(`-- Tabla: ${tableName}`);
    lines.push(`-- ----------------------------------------------------------------------------`);

    const cols = db
      .prepare(`PRAGMA table_info(${safeSqlite})`)
      .all() as unknown as PragmaColumnInfo[];
    const colNames = cols.map((c) => c.name).filter((n) => isValidIdentifier(n));
    const pkColName = cols.find((c) => c.pk === 1)?.name ?? null;
    const selectCols =
      colNames.length > 0 ? colNames.map((c) => quoteForDialect(c, 'sqlite')).join(', ') : '*';
    const orderClause =
      pkColName && isValidIdentifier(pkColName)
        ? ` ORDER BY ${quoteForDialect(pkColName, 'sqlite')} ASC`
        : '';
    const rows =
      colNames.length > 0
        ? (db
            .prepare(`SELECT ${selectCols} FROM ${safeSqlite}${orderClause}`)
            .all() as Record<string, unknown>[])
        : [];

    // Para MySQL/phpMyAdmin y PostgreSQL, materializamos también las columnas calculadas por fórmula (fx)
    const calculatedSpecs =
      dialect === 'mysql' || dialect === 'pgsql'
        ? buildCalculatedColumnExportData(tableName, cols, rows, pkColName)
        : [];

    if (calculatedSpecs.length > 0) {
      lines.push(
        `-- Columnas calculadas por fórmula (fx) incluidas: ${calculatedSpecs
          .map((s) => `${s.meta.column_name} (${s.meta.formula})`)
          .join(', ')}`
      );
    }

    if (includeSchema) {
      const ddlStatements =
        dialect === 'sqlite'
          ? buildSqliteTableDdl(tableName)
          : buildPortableTableDdl(tableName, dialect, calculatedSpecs);
      for (const stmt of ddlStatements) {
        lines.push(stmt);
      }
      lines.push('');
    }

    if (includeData) {
      if (SESSION_SCHEMA_ONLY_TABLES.has(tableName.toLowerCase())) {
        lines.push('-- (Omitido por seguridad: los tokens de sesión activos no se incluyen en respaldos SQL)');
        lines.push('');
        continue;
      }

      if (colNames.length === 0) {
        continue;
      }

      if (rows.length === 0) {
        lines.push('-- (Sin registros)');
        lines.push('');
        continue;
      }

      totalRows += rows.length;
      const exportColNames = [
        ...colNames,
        ...calculatedSpecs.map((s) => s.meta.column_name),
      ];
      const quotedInsertCols = exportColNames.map((c) => quoteForDialect(c, dialect)).join(', ');
      const chunkSize = 50;

      for (let i = 0; i < rows.length; i += chunkSize) {
        const batch = rows.slice(i, i + chunkSize);
        const valueTuples = batch.map((row, batchOffset) => {
          const rowGlobalIndex = i + batchOffset;
          const formattedReal = colNames.map((colName) => {
            const colMeta = cols.find((c) => c.name === colName);
            const rawVal = row[colName];
            if (
              dialect === 'pgsql' &&
              colMeta?.type.toUpperCase().includes('BOOL') &&
              (rawVal === 0 || rawVal === 1)
            ) {
              return rawVal === 1 ? 'TRUE' : 'FALSE';
            }
            return escapeSqlLiteral(rawVal, dialect);
          });
          const formattedCalc = calculatedSpecs.map((spec) =>
            escapeSqlLiteral(spec.valuesByRowIndex[rowGlobalIndex], dialect)
          );
          return `  (${[...formattedReal, ...formattedCalc].join(', ')})`;
        });
        lines.push(`INSERT INTO ${qTable} (${quotedInsertCols}) VALUES`);
        lines.push(`${valueTuples.join(',\n')};`);
      }

      if (dialect === 'pgsql') {
        const hasIdPk = cols.some(
          (c) => c.pk === 1 && c.name.toLowerCase() === 'id' && c.type.toUpperCase().includes('INT')
        );
        if (hasIdPk) {
          lines.push(
            `SELECT setval(pg_get_serial_sequence('${tableName}', 'id'), COALESCE((SELECT MAX("id") FROM ${qTable}), 1), true);`
          );
        }
      }

      lines.push('');
    }
  }

  if (wrapTransaction) {
    lines.push('COMMIT;');
  }
  if (dialect === 'sqlite') {
    lines.push('PRAGMA foreign_keys = ON;');
  } else if (dialect === 'mysql') {
    lines.push('SET FOREIGN_KEY_CHECKS = 1;');
  }
  lines.push('');

  const sql = lines.join('\n');
  const byteSize = Buffer.byteLength(sql, 'utf8');
  const sha256 = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');

  return {
    sql,
    filename,
    dialect,
    scope,
    tablesExported: tablesToExport,
    totalRows,
    byteSize,
    sha256,
    generatedAt,
  };
}
