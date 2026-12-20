// Pure netting rules. Amounts are atomic units (1e-8 TAZ) carried as decimal strings
// and added as BigInt, so no floating point ever touches a balance.
import { isHex32, isHex64 } from './encoding.js';

export const PARTIES = ['A', 'B', 'C'] as const;
export type Party = (typeof PARTIES)[number];
export const NETWORK = 'testnet';
export const DEMO_MAX_UNITS = 10_000_000_000n; // 100 TAZ, a sanity cap for the demo

export class NettingError extends Error {
  constructor(public code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'NettingError';
  }
}

export const ensure = (ok: unknown, code: string, detail?: string): void => {
  if (!ok) throw new NettingError(code, detail);
};

export const isParty = (v: unknown): v is Party => PARTIES.includes(v as Party);

export interface Invoice {
  invoiceId: string;
  from: Party; // debtor
  to: Party; // creditor
  units: string;
  token: string; // 32 lowercase hex, links an earlier Zcash payment to this invoice
}

// A payment as one participant read it from their own wallet. The app cannot
// authenticate this; it is the participant's own record.
export interface Observation {
  network: string;
  shielded: boolean;
  confirmations: number;
  txid: string;
  memo: string;
  recipient: Party;
  units: string;
}

export function parseUnits(s: unknown): bigint {
  ensure(typeof s === 'string' && /^[1-9][0-9]{0,14}$/.test(s), 'BAD_AMOUNT', String(s));
  const v = BigInt(s as string);
  ensure(v <= DEMO_MAX_UNITS, 'AMOUNT_OVER_LIMIT', String(s));
  return v;
}

export const POSITION_RE = /^(0|-?[1-9][0-9]{0,17})$/;
export const ADVANCE_MEMO_RE = /^ZN2:P:([0-9a-f]{32})$/;

export function checkInvoices(me: Party, invoices: Invoice[]): void {
  ensure(isParty(me), 'UNKNOWN_PARTY', String(me));
  const ids = new Set<string>();
  const tokens = new Set<string>();
  for (const inv of invoices) {
    ensure(typeof inv.invoiceId === 'string' && inv.invoiceId.length > 0, 'EMPTY_FIELD', 'invoice_id');
    ensure(isParty(inv.from) && isParty(inv.to), 'UNKNOWN_PARTY', inv.invoiceId);
    ensure(inv.from !== inv.to, 'SELF_DEBT', inv.invoiceId);
    ensure(inv.from === me || inv.to === me, 'FOREIGN_INVOICE', inv.invoiceId);
    ensure(!ids.has(inv.invoiceId), 'DUPLICATE_INVOICE', inv.invoiceId);
    ensure(isHex32(inv.token), 'BAD_INVOICE_TOKEN', inv.invoiceId);
    ensure(!tokens.has(inv.token), 'DUPLICATE_TOKEN', inv.invoiceId);
    parseUnits(inv.units);
    ids.add(inv.invoiceId);
    tokens.add(inv.token);
  }
}

export interface OpenInvoice {
  invoiceId: string;
  from: Party;
  to: Party;
  original: string;
  applied: string;
  open: string;
}

// Open balances are always recomputed from the unchanged original file plus unique
// confirmed observations, never from an already-reduced figure.
export function reconcile(me: Party, invoices: Invoice[], observations: Observation[]) {
  checkInvoices(me, invoices);
  const byToken = new Map(invoices.map((inv) => [inv.token, { inv, applied: 0n }]));
  const seen = new Set<string>();
  for (const r of observations) {
    ensure(r.network === NETWORK && r.shielded === true, 'WRONG_NETWORK_OR_POOL', r.txid);
    ensure(Number.isSafeInteger(r.confirmations) && r.confirmations >= 1, 'PENDING', r.txid);
    // MVP admits one relevant output per transaction, so the txid is the dedup key.
    ensure(isHex64(r.txid) && !seen.has(r.txid), 'INVALID_OR_DUPLICATE_TX', r.txid);
    seen.add(r.txid);
    const token = ADVANCE_MEMO_RE.exec(r.memo)?.[1];
    const entry = token ? byToken.get(token) : undefined;
    ensure(entry && r.recipient === entry.inv.to, 'UNMATCHED_PAYMENT', r.txid);
    entry!.applied += parseUnits(r.units);
    ensure(entry!.applied <= BigInt(entry!.inv.units), 'OVERPAID', entry!.inv.invoiceId);
  }
  let position = 0n;
  const open: OpenInvoice[] = [];
  for (const { inv, applied } of byToken.values()) {
    const rest = BigInt(inv.units) - applied;
    position += inv.to === me ? rest : -rest;
    open.push({ invoiceId: inv.invoiceId, from: inv.from, to: inv.to, original: inv.units, applied: applied.toString(), open: rest.toString() });
  }
  return { position: position.toString(), open };
}

export const localPosition = (me: Party, invoices: Invoice[], observations: Observation[]): string =>
  reconcile(me, invoices, observations).position;

export type PositionRow = [Party, string, string]; // role, key fingerprint, signed position
export type SettlementPart = [] | ['A', 'B', string, string]; // from, to, address, units
export type Plan = ['ZN2', string, string, PositionRow[], SettlementPart];

// Built by the coordinator from three signed positions. It sees only these numbers,
// the roster and B's address: no invoices, tokens or earlier payments.
export function makePlan(
  roundId: string,
  positions: Record<Party, string>,
  roster: Record<Party, string>,
  receiver: string | null,
): Plan {
  ensure(typeof roundId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(roundId), 'NO_ROUND');
  ensure(new Set(PARTIES.map((p) => roster[p])).size === 3, 'BAD_ROSTER');
  const rows = PARTIES.map((p): PositionRow => {
    const s = positions[p];
    ensure(typeof s === 'string' && POSITION_RE.test(s), 'BAD_POSITION', p);
    ensure(isHex64(roster[p]), 'BAD_ROSTER', p);
    return [p, roster[p], s];
  });
  ensure(rows.reduce((sum, r) => sum + BigInt(r[2]), 0n) === 0n, 'UNBALANCED');
  const zero = rows.every((r) => r[2] === '0');
  if (zero) return ['ZN2', NETWORK, roundId, rows, []];
  // Scope agreed by the three companies: A pays B, C is neutral. Anything else
  // needs a new agreement, so it is refused rather than silently rerouted.
  ensure(BigInt(positions.A) < 0n && BigInt(positions.B) > 0n && positions.C === '0', 'UNSUPPORTED_DIRECTION');
  ensure(typeof receiver === 'string' && receiver.length > 0, 'NO_RECEIVER');
  return ['ZN2', NETWORK, roundId, rows, ['A', 'B', receiver!, positions.B]];
}

// Synthetic jury scenario only: runs every party's local computation in one place.
export function scenarioPositions(invoices: Invoice[], observations: Partial<Record<Party, Observation[]>>) {
  return Object.fromEntries(
    PARTIES.map((p) => [p, localPosition(p, invoices.filter((i) => i.from === p || i.to === p), observations[p] ?? [])]),
  ) as Record<Party, string>;
}
