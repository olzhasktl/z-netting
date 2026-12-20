// Accounting export import (template format). The whole file is validated before it can
// replace a company's snapshot; nothing here leaves the browser. Amounts become BigInt
// atomic units from the decimal string, never via floating point.
import type { BusinessRow } from '../../../shared/discovery.js';

export interface ImportError { line: number; message: string }
export interface ImportResult {
  rows: BusinessRow[];
  errors: ImportError[];
  columns: Record<string, string>; // field -> header found in the file
  delimiter: ',' | ';';
}

const ALIASES: Record<string, string[]> = {
  company_bin: ['company_bin', 'бин компании', 'бин организации'],
  as_of: ['as_of', 'дата среза', 'на дату'],
  counterparty_bin: ['counterparty_bin', 'бин контрагента', 'бин/иин контрагента'],
  counterparty_name: ['counterparty_name', 'контрагент', 'наименование контрагента'],
  document_no: ['document_no', 'номер документа', '№ документа', 'документ'],
  document_date: ['document_date', 'дата документа'],
  direction: ['direction', 'вид задолженности'],
  amount: ['amount', 'сумма'],
  currency: ['currency', 'валюта'],
  we_owe: ['we_owe', 'мы должны'],
  owed_to_us: ['owed_to_us', 'нам должны'],
};
const REQUIRED = ['counterparty_bin', 'document_no', 'document_date', 'currency'];

export const TEMPLATE_HEADER = 'company_bin,as_of,counterparty_bin,counterparty_name,document_no,document_date,direction,amount,currency';

// RFC 4180 style: quoted fields may contain the delimiter, quotes ("") and newlines.
export function parseDelimited(text: string): { delimiter: ',' | ';'; records: { line: number; cells: string[] }[] } {
  const body = text.replace(/^\uFEFF/, '');
  const firstLine = body.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',') as ',' | ';';
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [], cell = '', quoted = false, line = 1, start = 1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === '\n') line++; cell += ch; }
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      cells.push(cell);
      if (cells.some((c) => c.trim() !== '')) records.push({ line: start, cells: cells.map((c) => c.trim()) });
      cells = []; cell = ''; line++; start = line;
    } else cell += ch;
  }
  cells.push(cell);
  if (cells.some((c) => c.trim() !== '')) records.push({ line: start, cells: cells.map((c) => c.trim()) });
  return { delimiter, records };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const BIN = /^\d{12}$/;

function toUnits(text: string): string | null {
  const m = /^(\d+)(?:[.,](\d{1,8}))?$/.exec(text.replace(/\s/g, ''));
  if (!m) return null;
  return (BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? '').padEnd(8, '0'))).toString();
}

function direction(text: string): 'payable' | 'receivable' | null {
  const t = text.toLowerCase();
  if (['payable', 'кредиторская', 'мы должны'].includes(t)) return 'payable';
  if (['receivable', 'дебиторская', 'нам должны'].includes(t)) return 'receivable';
  return null;
}

export function parseBusinessCsv(text: string, profile: { bin: string; name: string }, asOf: string): ImportResult {
  const { delimiter, records } = parseDelimited(text);
  const errors: ImportError[] = [];
  if (records.length === 0) return { rows: [], errors: [{ line: 1, message: 'The file is empty.' }], columns: {}, delimiter };
  const header = records[0].cells.map((h) => h.toLowerCase());
  const columns: Record<string, string> = {};
  const index: Record<string, number> = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) { index[field] = i; columns[field] = records[0].cells[i]; }
  }
  const missing = REQUIRED.filter((f) => index[f] === undefined);
  const hasAmount = index.amount !== undefined && index.direction !== undefined;
  const hasSplit = index.we_owe !== undefined && index.owed_to_us !== undefined;
  if (!hasAmount && !hasSplit) missing.push('amount and direction (or "We owe" / "Owed to us")');
  if (missing.length) return { rows: [], errors: [{ line: 1, message: `Missing columns: ${missing.join(', ')}. Use the template header.` }], columns, delimiter };

  const rows: BusinessRow[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of records.slice(1)) {
    const get = (f: string) => (index[f] === undefined ? '' : cells[index[f]] ?? '');
    const err = (message: string) => errors.push({ line, message });
    const companyBin = index.company_bin === undefined ? profile.bin : get('company_bin');
    const rowAsOf = index.as_of === undefined ? asOf : get('as_of');
    const cpBin = get('counterparty_bin');
    const docNo = get('document_no');
    const docDate = get('document_date');
    const currency = get('currency').toUpperCase();
    let dir: 'payable' | 'receivable' | null = null;
    let amountText = '';
    if (hasAmount) { dir = direction(get('direction')); amountText = get('amount'); }
    else {
      const owe = get('we_owe'), owed = get('owed_to_us');
      if ((owe === '') === (owed === '')) { err('Fill exactly one of "We owe" and "Owed to us".'); continue; }
      dir = owe !== '' ? 'payable' : 'receivable';
      amountText = owe !== '' ? owe : owed;
    }
    const before = errors.length;
    if (companyBin !== profile.bin) err(`Owner BIN ${companyBin || '(empty)'} does not match ${profile.name} (${profile.bin}).`);
    if (rowAsOf !== asOf) err(`Cut-off date ${rowAsOf || '(empty)'} differs from the round date ${asOf}.`);
    if (!BIN.test(cpBin)) err(`Counterparty BIN "${cpBin}" must be 12 digits. Leading zeros may have been lost in a spreadsheet; they are not guessed.`);
    else if (cpBin === profile.bin) err('Counterparty BIN equals your own BIN.');
    if (!docNo) err('Document number is empty.');
    if (!ISO.test(docDate)) err(`Document date "${docDate}" must be YYYY-MM-DD.`);
    else if (docDate > asOf) err(`Document date ${docDate} is after the cut-off ${asOf}.`);
    if (!dir) err(`Direction "${get('direction')}" must be payable or receivable.`);
    const units = toUnits(amountText);
    if (amountText.trim().startsWith('-')) err(`Amount ${amountText} is negative. Export open balances as positive numbers.`);
    else if (units === null) err(`Amount "${amountText}" is not a decimal with up to 8 places.`);
    else if (units === '0') err('Amount is zero.');
    if (currency !== 'TAZ') err(`Currency ${currency || '(empty)'}: only TAZ connects to the settlement protocol.`);
    const dupKey = `${cpBin}#${docNo}#${dir}`;
    if (seen.has(dupKey)) err(`Document ${docNo} appears twice for the same counterparty.`);
    seen.add(dupKey);
    if (errors.length > before) continue;
    rows.push({ line, companyBin, asOf: rowAsOf, counterpartyBin: cpBin, counterpartyName: get('counterparty_name'), documentNo: docNo, documentDate: docDate, direction: dir!, units: units!, currency });
  }
  if (records.length === 1) errors.push({ line: 1, message: 'No document rows under the header.' });
  return { rows: errors.length ? [] : rows, errors, columns, delimiter };
}
