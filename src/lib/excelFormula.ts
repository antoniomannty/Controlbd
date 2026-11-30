export type FormulaFormat = 'number' | 'currency' | 'percent' | 'text';
export type SummaryOp = 'none' | 'sum' | 'avg' | 'count' | 'counta' | 'min' | 'max' | 'stdev';
export type CellFormulaMode = 'relative' | 'fixed';

export interface TableCalculatedColumn {
  id: number;
  table_name: string;
  column_name: string;
  formula: string;
  format: FormulaFormat;
  decimals: number;
  base_row: number;
  cell_mode: CellFormulaMode;
  position: number;
}

export interface EvaluateFormulaOptions {
  gridColumns?: string[];
  rowIndex?: number; // 1-based row index being evaluated
  baseRow?: number; // 1-based anchor row where the formula was written
  cellMode?: CellFormulaMode;
}

export interface ParsedCellRef {
  absCol: boolean;
  colLetters: string;
  colIndex: number;
  absRow: boolean;
  rowNumber: number;
}

export interface HighlightedCellTarget {
  colIndex: number;
  colName: string;
  rowIndex: number; // 1-based
  colorIndex: number;
}

export const SUMMARY_OP_LABELS: Record<SummaryOp, string> = {
  none: '—',
  sum: 'Suma',
  avg: 'Promedio',
  count: 'Contar núm.',
  counta: 'Contar datos',
  min: 'Mínimo',
  max: 'Máximo',
  stdev: 'Desv. est.',
};

export const EXCEL_FUNCTION_SNIPPETS: {
  label: string;
  snippet: string;
  description: string;
}[] = [
  { label: 'SUMA', snippet: 'SUMA(', description: 'Suma celdas, rangos (B1:D1) o valores' },
  { label: 'PROMEDIO', snippet: 'PROMEDIO(', description: 'Calcula el promedio de celdas o rangos' },
  { label: 'PRODUCTO', snippet: 'PRODUCTO(', description: 'Multiplica un rango o lista de celdas' },
  { label: 'REDONDEAR', snippet: 'REDONDEAR(, 2)', description: 'Redondea a N decimales' },
  { label: 'SI', snippet: 'SI(, "Sí", "No")', description: 'Condición lógica entre celdas' },
  { label: 'SI.ERROR', snippet: 'SI.ERROR(, 0)', description: 'Devuelve un respaldo si hay error (#¡DIV/0! / #¡REF!)' },
  { label: 'MIN', snippet: 'MIN(', description: 'Valor mínimo de celdas o rango' },
  { label: 'MAX', snippet: 'MAX(', description: 'Valor máximo de celdas o rango' },
  { label: 'DESVEST', snippet: 'DESVEST(', description: 'Desviación estándar de un rango' },
  { label: 'PCT_TOTAL', snippet: 'PCT_TOTAL()', description: 'Porcentaje de la fila sobre el total de columna' },
  { label: 'CONCAT', snippet: 'CONCAT(, " ", )', description: 'Une textos y celdas' },
];

export function colIndexToLetter(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

export function letterToColIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let result = 0;
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    result = result * 26 + (code - 64);
  }
  return result - 1;
}

export function parseCellReference(ident: string): ParsedCellRef | null {
  const match = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/.exec(ident.trim());
  if (!match) return null;
  const colLetters = match[2].toUpperCase();
  const colIndex = letterToColIndex(colLetters);
  const rowNumber = Number.parseInt(match[4], 10);
  if (colIndex < 0 || !Number.isFinite(rowNumber) || rowNumber < 1) return null;
  return {
    absCol: match[1] === '$',
    colLetters,
    colIndex,
    absRow: match[3] === '$',
    rowNumber,
  };
}

export function formatCellCoord(
  colIndex: number,
  rowIndex: number,
  absCol = false,
  absRow = false
): string {
  return `${absCol ? '$' : ''}${colIndexToLetter(colIndex)}${absRow ? '$' : ''}${rowIndex}`;
}

type TokenType =
  | 'number'
  | 'string'
  | 'boolean'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'colon'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
}

function tokenizeFormula(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i++;
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ type: 'comma', value: ',' });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon', value: ':' });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = '';
      while (i < input.length && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i++;
        }
        str += input[i++];
      }
      if (i >= input.length) throw new Error('Cadena de texto sin cerrar.');
      i++;
      tokens.push({ type: 'string', value: str });
      continue;
    }
    if (ch === '[') {
      i++;
      let ident = '';
      while (i < input.length && input[i] !== ']') {
        ident += input[i++];
      }
      if (i >= input.length) throw new Error('Referencia de columna [ ] sin cerrar.');
      i++;
      tokens.push({ type: 'ident', value: ident.trim() });
      continue;
    }
    // Two-char operators
    const two = input.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', '=='].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%^&=<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let numStr = '';
      let seenDot = false;
      while (i < input.length && (/[0-9]/.test(input[i]) || (!seenDot && input[i] === '.'))) {
        if (input[i] === '.') seenDot = true;
        numStr += input[i++];
      }
      tokens.push({ type: 'number', value: numStr });
      continue;
    }
    // Absolute cell references starting with '$' like $B$1 or $A1
    if (ch === '$') {
      const rest = input.slice(i);
      const cellMatch = /^\$[a-zA-Z]{1,3}\$?[1-9][0-9]*/.exec(rest);
      if (cellMatch) {
        tokens.push({ type: 'ident', value: cellMatch[0] });
        i += cellMatch[0].length;
        continue;
      }
      throw new Error('Referencia absoluta "$" inválida (ej. $B$1).');
    }
    if (/[a-zA-Z_áéíóúÁÉÍÓÚñÑ]/.test(ch)) {
      let ident = '';
      while (i < input.length && /[a-zA-Z0-9_.áéíóúÁÉÍÓÚñÑ]/.test(input[i])) {
        ident += input[i++];
      }
      // Support mixed absolute row syntax like B$1 or AA$12
      if (/^[a-zA-Z]{1,3}$/.test(ident) && input[i] === '$' && /[1-9]/.test(input[i + 1] ?? '')) {
        ident += input[i++];
        while (i < input.length && /[0-9]/.test(input[i])) {
          ident += input[i++];
        }
      }
      const upper = ident.toUpperCase();
      if (upper === 'TRUE' || upper === 'VERDADERO') {
        tokens.push({ type: 'boolean', value: 'true' });
      } else if (upper === 'FALSE' || upper === 'FALSO') {
        tokens.push({ type: 'boolean', value: 'false' });
      } else {
        tokens.push({ type: 'ident', value: ident });
      }
      continue;
    }
    throw new Error(`Carácter no reconocido en fórmula: "${ch}"`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

type EvalVal = string | number | boolean | null;

function toNum(v: EvalVal): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : NaN;
}

function toStrictNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

function isTruthy(v: EvalVal): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string') return v.trim() !== '' && v.toLowerCase() !== 'false';
  return false;
}

function resolveColumnValue(
  colName: string,
  row: Record<string, unknown>
): { found: boolean; value: EvalVal } {
  if (Object.prototype.hasOwnProperty.call(row, colName)) {
    const v = row[colName];
    return { found: true, value: v === undefined ? null : (v as EvalVal) };
  }
  const lower = colName.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === lower) {
      const v = row[key];
      return { found: true, value: v === undefined ? null : (v as EvalVal) };
    }
  }
  return { found: false, value: null };
}

function resolveColumnArray(colName: string, allRows: Record<string, unknown>[]): number[] {
  const nums: number[] = [];
  for (const r of allRows) {
    const res = resolveColumnValue(colName, r);
    const n = toStrictNum(res.value);
    if (n !== null) nums.push(n);
  }
  return nums;
}

function resolveEffectiveRow(
  ref: ParsedCellRef,
  rowIndex: number,
  baseRow: number,
  cellMode: CellFormulaMode
): number {
  if (cellMode === 'fixed' || ref.absRow) {
    return ref.rowNumber;
  }
  return ref.rowNumber + (rowIndex - baseRow);
}

export function extractReferencedCells(
  rawFormula: string,
  gridColumns: string[],
  rowCount: number,
  baseRow = 1,
  cellMode: CellFormulaMode = 'relative',
  previewRow = 1
): HighlightedCellTarget[] {
  const trimmed = rawFormula.trim();
  if (!trimmed) return [];
  const expr = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!expr || gridColumns.length === 0 || rowCount <= 0) return [];

  try {
    const tokens = tokenizeFormula(expr);
    const targets: HighlightedCellTarget[] = [];
    const seen = new Set<string>();
    let colorCounter = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type !== 'ident') continue;

      // Range A1:B5
      if (tokens[i + 1]?.type === 'colon' && tokens[i + 2]?.type === 'ident') {
        const startRef = parseCellReference(tok.value);
        const endRef = parseCellReference(tokens[i + 2].value);
        if (startRef && endRef) {
          const rStart = resolveEffectiveRow(startRef, previewRow, baseRow, cellMode);
          const rEnd = resolveEffectiveRow(endRef, previewRow, baseRow, cellMode);
          const minR = Math.max(1, Math.min(rStart, rEnd));
          const maxR = Math.min(rowCount, Math.max(rStart, rEnd));
          const minC = Math.max(0, Math.min(startRef.colIndex, endRef.colIndex));
          const maxC = Math.min(gridColumns.length - 1, Math.max(startRef.colIndex, endRef.colIndex));
          const colorIndex = colorCounter++;
          for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
              const key = `${c}:${r}`;
              if (!seen.has(key)) {
                seen.add(key);
                targets.push({
                  colIndex: c,
                  colName: gridColumns[c],
                  rowIndex: r,
                  colorIndex,
                });
              }
            }
          }
          i += 2;
          continue;
        }
      }

      // Single cell ref (skip if followed by '(' which is a function call)
      if (tokens[i + 1]?.type === 'lparen') continue;
      const ref = parseCellReference(tok.value);
      if (ref && ref.colIndex < gridColumns.length) {
        const effRow = resolveEffectiveRow(ref, previewRow, baseRow, cellMode);
        if (effRow >= 1 && effRow <= rowCount) {
          const key = `${ref.colIndex}:${effRow}`;
          if (!seen.has(key)) {
            seen.add(key);
            targets.push({
              colIndex: ref.colIndex,
              colName: gridColumns[ref.colIndex],
              rowIndex: effRow,
              colorIndex: colorCounter++,
            });
          }
        }
      }
    }
    return targets;
  } catch {
    return [];
  }
}

export function evaluateExcelFormula(
  rawFormula: string,
  row: Record<string, unknown>,
  allRows: Record<string, unknown>[] = [row],
  options: EvaluateFormulaOptions = {}
): { value: EvalVal; error?: string } {
  const trimmed = rawFormula.trim();
  if (!trimmed) return { value: null, error: 'Fórmula vacía.' };
  const expr = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!expr) return { value: null, error: 'Fórmula incompleta.' };

  const gridColumns = options.gridColumns ?? [];
  const rowIndex = options.rowIndex ?? 1;
  const baseRow = options.baseRow ?? 1;
  const cellMode: CellFormulaMode = options.cellMode ?? 'relative';

  try {
    const tokens = tokenizeFormula(expr);
    let pos = 0;

    const peek = (offset = 0) => tokens[pos + offset] ?? tokens[tokens.length - 1];
    const consume = () => tokens[pos++];

    function resolveCellRange(startIdent: string, endIdent: string): EvalVal[] {
      const startRef = parseCellReference(startIdent);
      const endRef = parseCellReference(endIdent);
      if (!startRef || !endRef) {
        throw new Error(`Rango de celdas inválido: "${startIdent}:${endIdent}"`);
      }
      if (gridColumns.length === 0) {
        throw new Error('No hay columnas disponibles para resolver rangos.');
      }
      if (startRef.colIndex >= gridColumns.length || endRef.colIndex >= gridColumns.length) {
        throw new Error('#¡REF!');
      }

      const r1 = resolveEffectiveRow(startRef, rowIndex, baseRow, cellMode);
      const r2 = resolveEffectiveRow(endRef, rowIndex, baseRow, cellMode);
      const minR = Math.max(1, Math.min(r1, r2));
      const maxR = Math.min(allRows.length, Math.max(r1, r2));
      const minC = Math.min(startRef.colIndex, endRef.colIndex);
      const maxC = Math.max(startRef.colIndex, endRef.colIndex);

      const vals: EvalVal[] = [];
      if (maxR < 1 || minR > allRows.length) {
        return vals;
      }

      for (let r = minR; r <= maxR; r++) {
        const targetRow = allRows[r - 1];
        if (!targetRow) continue;
        for (let c = minC; c <= maxC; c++) {
          const colName = gridColumns[c];
          if (!colName) continue;
          const res = resolveColumnValue(colName, targetRow);
          vals.push(res.found ? res.value : null);
        }
      }
      return vals;
    }

    function resolveSingleCellOrColumn(ident: string): EvalVal {
      const ref = parseCellReference(ident);
      const hasDollar = Boolean(ref && (ref.absCol || ref.absRow));

      if (!hasDollar) {
        const colRes = resolveColumnValue(ident, row);
        if (colRes.found) {
          return colRes.value;
        }
      }

      if (ref && gridColumns.length > 0) {
        if (ref.colIndex >= gridColumns.length) {
          throw new Error(`#¡REF! (${ref.colLetters})`);
        }
        const effectiveRow = resolveEffectiveRow(ref, rowIndex, baseRow, cellMode);
        if (effectiveRow < 1 || effectiveRow > allRows.length) {
          throw new Error('#¡REF!');
        }
        const colName = gridColumns[ref.colIndex];
        const targetRow = allRows[effectiveRow - 1];
        const cellRes = resolveColumnValue(colName, targetRow);
        return cellRes.found ? cellRes.value : null;
      }

      throw new Error(`Columna o celda no encontrada: "${ident}"`);
    }

    function parseComparison(): EvalVal {
      let left = parseConcat();
      while (peek().type === 'op' && ['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(peek().value)) {
        const op = consume().value;
        const right = parseConcat();
        if (op === '=' || op === '==') {
          if (typeof left === 'number' || typeof right === 'number') {
            left = toNum(left) === toNum(right);
          } else {
            left = String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();
          }
        } else if (op === '!=' || op === '<>') {
          if (typeof left === 'number' || typeof right === 'number') {
            left = toNum(left) !== toNum(right);
          } else {
            left = String(left ?? '').toLowerCase() !== String(right ?? '').toLowerCase();
          }
        } else {
          const lNum = toNum(left);
          const rNum = toNum(right);
          if (op === '<') left = lNum < rNum;
          else if (op === '<=') left = lNum <= rNum;
          else if (op === '>') left = lNum > rNum;
          else if (op === '>=') left = lNum >= rNum;
        }
      }
      return left;
    }

    function parseConcat(): EvalVal {
      let left = parseAddSub();
      while (peek().type === 'op' && peek().value === '&') {
        consume();
        const right = parseAddSub();
        left = `${left ?? ''}${right ?? ''}`;
      }
      return left;
    }

    function parseAddSub(): EvalVal {
      let left = parseMulDiv();
      while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseMulDiv();
        const a = toNum(left);
        const b = toNum(right);
        if (Number.isNaN(a) || Number.isNaN(b)) {
          throw new Error('#¡VALOR!');
        }
        left = op === '+' ? a + b : a - b;
      }
      return left;
    }

    function parseMulDiv(): EvalVal {
      let left = parsePower();
      while (
        peek().type === 'op' &&
        (peek().value === '*' || peek().value === '/' || peek().value === '%')
      ) {
        const op = consume().value;
        const right = parsePower();
        const a = toNum(left);
        const b = toNum(right);
        if (Number.isNaN(a) || Number.isNaN(b)) throw new Error('#¡VALOR!');
        if ((op === '/' || op === '%') && b === 0) throw new Error('#¡DIV/0!');
        left = op === '*' ? a * b : op === '/' ? a / b : a % b;
      }
      return left;
    }

    function parsePower(): EvalVal {
      const left = parseUnary();
      if (peek().type === 'op' && peek().value === '^') {
        consume();
        const right = parsePower();
        const a = toNum(left);
        const b = toNum(right);
        if (Number.isNaN(a) || Number.isNaN(b)) throw new Error('#¡VALOR!');
        return Math.pow(a, b);
      }
      return left;
    }

    function parseUnary(): EvalVal {
      if (peek().type === 'op' && (peek().value === '-' || peek().value === '+')) {
        const op = consume().value;
        const val = parseUnary();
        const n = toNum(val);
        if (Number.isNaN(n)) throw new Error('#¡VALOR!');
        return op === '-' ? -n : n;
      }
      return parsePrimary();
    }

    function parseFunctionCall(fnName: string): EvalVal {
      const upper = fnName.toUpperCase();
      consume(); // '('

      if (upper === 'ROW' || upper === 'FILA') {
        if (peek().type === 'rparen') {
          consume();
          return rowIndex;
        }
        if (peek().type === 'ident') {
          const ref = parseCellReference(consume().value);
          if (peek().type !== 'rparen') throw new Error(`Falta ")" en ${upper}.`);
          consume();
          return ref ? resolveEffectiveRow(ref, rowIndex, baseRow, cellMode) : rowIndex;
        }
      }

      // Column-level aggregate functions taking a column name or cell reference
      if (
        [
          'COL_SUM',
          'SUMA_COL',
          'COL_AVG',
          'PROMEDIO_COL',
          'COL_MIN',
          'MIN_COL',
          'COL_MAX',
          'MAX_COL',
          'COL_COUNT',
          'CONTAR_COL',
          'PCT_TOTAL',
        ].includes(upper)
      ) {
        const argTok = peek();
        if (argTok.type !== 'ident' && argTok.type !== 'string') {
          throw new Error(`La función ${upper} requiere una columna o celda.`);
        }
        const rawArg = consume().value;
        if (peek().type !== 'rparen') {
          throw new Error(`Falta paréntesis de cierre en ${upper}.`);
        }
        consume();
        let colName = rawArg;
        if (!resolveColumnValue(colName, row).found) {
          const cellRef = parseCellReference(rawArg);
          if (cellRef && gridColumns[cellRef.colIndex]) {
            colName = gridColumns[cellRef.colIndex];
          }
        }
        const nums = resolveColumnArray(colName, allRows);
        if (upper === 'COL_SUM' || upper === 'SUMA_COL') {
          return nums.reduce((a, b) => a + b, 0);
        }
        if (upper === 'COL_AVG' || upper === 'PROMEDIO_COL') {
          return nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length;
        }
        if (upper === 'COL_MIN' || upper === 'MIN_COL') {
          return nums.length === 0 ? 0 : Math.min(...nums);
        }
        if (upper === 'COL_MAX' || upper === 'MAX_COL') {
          return nums.length === 0 ? 0 : Math.max(...nums);
        }
        if (upper === 'COL_COUNT' || upper === 'CONTAR_COL') {
          return nums.length;
        }
        if (upper === 'PCT_TOTAL') {
          const total = nums.reduce((a, b) => a + b, 0);
          if (total === 0) return 0;
          const cellRes = resolveColumnValue(colName, row);
          const cellNum = toStrictNum(cellRes.value) ?? 0;
          return (cellNum / total) * 100;
        }
      }

      // IFERROR / SI.ERROR lazy handling
      if (upper === 'IFERROR' || upper === 'SI.ERROR') {
        const savedPos = pos;
        try {
          const primaryVal = parseComparison();
          if (peek().type === 'comma') {
            consume();
            let depth = 0;
            while (peek().type !== 'eof') {
              if (peek().type === 'lparen') depth++;
              else if (peek().type === 'rparen') {
                if (depth === 0) break;
                depth--;
              }
              consume();
            }
          }
          if (peek().type === 'rparen') consume();
          return primaryVal;
        } catch {
          pos = savedPos;
          let depth = 0;
          while (peek().type !== 'eof') {
            if (peek().type === 'lparen') depth++;
            else if (peek().type === 'rparen') {
              if (depth === 0) break;
              depth--;
            } else if (peek().type === 'comma' && depth === 0) {
              consume();
              break;
            }
            consume();
          }
          const fallback = peek().type === 'rparen' ? '' : parseComparison();
          if (peek().type === 'rparen') consume();
          return fallback;
        }
      }

      const args: EvalVal[] = [];
      const pushArgOrRange = () => {
        if (
          peek(0).type === 'ident' &&
          peek(1).type === 'colon' &&
          peek(2).type === 'ident'
        ) {
          const startIdent = consume().value;
          consume(); // ':'
          const endIdent = consume().value;
          const expanded = resolveCellRange(startIdent, endIdent);
          args.push(...expanded);
        } else {
          args.push(parseComparison());
        }
      };

      if (peek().type !== 'rparen') {
        pushArgOrRange();
        while (peek().type === 'comma') {
          consume();
          pushArgOrRange();
        }
      }
      if (peek().type !== 'rparen') {
        throw new Error(`Falta ")" en función ${upper}.`);
      }
      consume();

      const numArgs = () =>
        args
          .map((a) => toStrictNum(a))
          .filter((n): n is number => n !== null);

      switch (upper) {
        case 'SUM':
        case 'SUMA':
          return numArgs().reduce((a, b) => a + b, 0);
        case 'PRODUCT':
        case 'PRODUCTO': {
          const ns = numArgs();
          return ns.length === 0 ? 0 : ns.reduce((a, b) => a * b, 1);
        }
        case 'AVERAGE':
        case 'AVG':
        case 'PROMEDIO': {
          const ns = numArgs();
          return ns.length === 0 ? 0 : ns.reduce((a, b) => a + b, 0) / ns.length;
        }
        case 'MEDIAN':
        case 'MEDIANA': {
          const ns = numArgs().sort((a, b) => a - b);
          if (ns.length === 0) return 0;
          const mid = Math.floor(ns.length / 2);
          return ns.length % 2 !== 0 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2;
        }
        case 'STDEV':
        case 'DESVEST':
        case 'DESVEST.M': {
          const ns = numArgs();
          if (ns.length < 2) return 0;
          const mean = ns.reduce((a, b) => a + b, 0) / ns.length;
          const variance = ns.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / (ns.length - 1);
          return Math.sqrt(variance);
        }
        case 'MIN': {
          const ns = numArgs();
          return ns.length === 0 ? 0 : Math.min(...ns);
        }
        case 'MAX': {
          const ns = numArgs();
          return ns.length === 0 ? 0 : Math.max(...ns);
        }
        case 'COUNT':
        case 'CONTAR':
          return numArgs().length;
        case 'COUNTA':
        case 'CONTARA':
          return args.filter((a) => a !== null && a !== undefined && String(a).trim() !== '').length;
        case 'ROUND':
        case 'REDONDEAR': {
          const val = toNum(args[0] ?? 0);
          const dec = Math.max(0, Math.min(8, Math.trunc(toNum(args[1] ?? 0))));
          if (Number.isNaN(val)) throw new Error('#¡VALOR!');
          const factor = Math.pow(10, dec);
          return Math.round(val * factor) / factor;
        }
        case 'ABS': {
          const val = toNum(args[0] ?? 0);
          if (Number.isNaN(val)) throw new Error('#¡VALOR!');
          return Math.abs(val);
        }
        case 'SQRT':
        case 'RAIZ': {
          const val = toNum(args[0] ?? 0);
          if (Number.isNaN(val) || val < 0) throw new Error('#¡NUM!');
          return Math.sqrt(val);
        }
        case 'POWER':
        case 'POTENCIA': {
          const base = toNum(args[0] ?? 0);
          const exp = toNum(args[1] ?? 1);
          if (Number.isNaN(base) || Number.isNaN(exp)) throw new Error('#¡VALOR!');
          return Math.pow(base, exp);
        }
        case 'INT':
        case 'ENTERO': {
          const val = toNum(args[0] ?? 0);
          if (Number.isNaN(val)) throw new Error('#¡VALOR!');
          return Math.floor(val);
        }
        case 'MOD':
        case 'RESIDUO': {
          const a = toNum(args[0] ?? 0);
          const b = toNum(args[1] ?? 1);
          if (Number.isNaN(a) || Number.isNaN(b) || b === 0) throw new Error('#¡DIV/0!');
          return a % b;
        }
        case 'IF':
        case 'SI':
          return isTruthy(args[0] ?? false) ? (args[1] ?? '') : (args[2] ?? '');
        case 'AND':
        case 'Y':
          return args.every(isTruthy);
        case 'OR':
        case 'O':
          return args.some(isTruthy);
        case 'NOT':
        case 'NO':
          return !isTruthy(args[0] ?? false);
        case 'CONCAT':
        case 'CONCATENAR':
          return args.map((a) => (a === null || a === undefined ? '' : String(a))).join('');
        case 'UPPER':
        case 'MAYUSC':
          return String(args[0] ?? '').toUpperCase();
        case 'LOWER':
        case 'MINUSC':
          return String(args[0] ?? '').toLowerCase();
        case 'TRIM':
        case 'ESPACIOS':
          return String(args[0] ?? '').trim();
        case 'LEN':
        case 'LARGO':
          return String(args[0] ?? '').length;
        default:
          throw new Error(`Función no soportada: ${upper}`);
      }
    }

    function parsePrimary(): EvalVal {
      const tok = peek();
      if (tok.type === 'number') {
        consume();
        return Number(tok.value);
      }
      if (tok.type === 'string') {
        consume();
        return tok.value;
      }
      if (tok.type === 'boolean') {
        consume();
        return tok.value === 'true';
      }
      if (tok.type === 'lparen') {
        consume();
        const val = parseComparison();
        if (peek().type !== 'rparen') {
          throw new Error('Falta paréntesis de cierre ")".');
        }
        consume();
        return val;
      }
      if (tok.type === 'ident') {
        const ident = consume().value;
        if (peek().type === 'lparen') {
          return parseFunctionCall(ident);
        }
        if (peek().type === 'colon') {
          throw new Error(`Los rangos como "${ident}:..." deben usarse dentro de una función (ej. SUMA(${ident}:...)).`);
        }
        return resolveSingleCellOrColumn(ident);
      }
      throw new Error('Expresión inesperada en la fórmula.');
    }

    const result = parseComparison();
    if (peek().type !== 'eof') {
      throw new Error(`Token inesperado: "${peek().value}"`);
    }
    return { value: result };
  } catch (err) {
    return {
      value: null,
      error: err instanceof Error ? err.message : '#ERROR',
    };
  }
}

export function formatFormulaResult(
  val: EvalVal,
  format: FormulaFormat,
  decimals = 2
): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Sí' : 'No';
  if (format === 'text' || typeof val === 'string') {
    const maybeNum = Number(val);
    if (format === 'text' || Number.isNaN(maybeNum) || String(val).trim() === '') {
      return String(val);
    }
    val = maybeNum;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '#ERROR';
    const d = Math.max(0, Math.min(6, decimals));
    const formatted = val.toLocaleString('es-ES', {
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    });
    if (format === 'currency') return `${formatted} €`;
    if (format === 'percent') return `${formatted}%`;
    return formatted;
  }
  return String(val);
}

export function computeColumnSummary(
  values: unknown[],
  op: SummaryOp
): { raw: number | null; display: string } {
  if (op === 'none') return { raw: null, display: '' };
  if (op === 'counta') {
    const c = values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').length;
    return { raw: c, display: c.toLocaleString('es-ES') };
  }
  const nums = values
    .map((v) => toStrictNum(v))
    .filter((n): n is number => n !== null);
  if (op === 'count') {
    return { raw: nums.length, display: nums.length.toLocaleString('es-ES') };
  }
  if (nums.length === 0) return { raw: null, display: '—' };

  let res = 0;
  if (op === 'sum') {
    res = nums.reduce((a, b) => a + b, 0);
  } else if (op === 'avg') {
    res = nums.reduce((a, b) => a + b, 0) / nums.length;
  } else if (op === 'min') {
    res = Math.min(...nums);
  } else if (op === 'max') {
    res = Math.max(...nums);
  } else if (op === 'stdev') {
    if (nums.length < 2) {
      res = 0;
    } else {
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const variance = nums.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / (nums.length - 1);
      res = Math.sqrt(variance);
    }
  }

  const isWhole = Math.abs(res - Math.round(res)) < 1e-9;
  return {
    raw: res,
    display: res.toLocaleString('es-ES', {
      minimumFractionDigits: isWhole ? 0 : 2,
      maximumFractionDigits: 2,
    }),
  };
}
