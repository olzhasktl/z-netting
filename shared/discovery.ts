// Business layer on top of the settlement protocol: normalise accounting rows, pair
// each company's claim with its counterparty's, find a debt cycle and turn it into the
// inputs of an ordinary ZN2 round. Pure functions; nothing here talks to the server.
import { formatUnits } from './zip321.js';
import { ADVANCE_MEMO_RE, localPosition, NETWORK, type Invoice, type Observation, type Party } from './netting.js';

export interface Company {
  bin: string;
  name: string;
  role: Party | null; // pinned settlement role, only for the three round participants
  status: 'demo_company' | 'joined' | 'invitation_pending';
}

export interface BusinessRow {
  line: number;
  companyBin: string;
  asOf: string;
  counterpartyBin: string;
  counterpartyName: string;
  documentNo: string;
  documentDate: string;
  direction: 'payable' | 'receivable';
  units: string; // atomic units, decimal string
  currency: string;
}

export interface Claim {
  owner: string;
  debtor: string;
  creditor: string;
  documentNo: string;
  documentDate: string;
  asOf: string;
  currency: string;
  units: string;
  line: number;
  counterpartyName: string;
  synthetic?: boolean; // fixed counterpart response used to illustrate a dispute
}

// A payment as one company read it in its own wallet. Linked to a document only by the
// memo token agreed for that document, never by amount.
export interface DiscoveryPayment {
  txid: string;
  units: string;
  memo: string;
  confirmations: number;
  shielded: boolean;
  network: string;
  recipientBin: string;
  source: 'manual' | 'simulation';
}

export type ObligationStatus = 'matched' | 'disputed' | 'pending' | 'not_connected' | 'excluded' | 'settled';

export interface Side { owner: string; units: string; applied: string; open: string; line: number; synthetic?: boolean }

export interface Obligation {
  key: string;
  debtor: string;
  creditor: string;
  documentNo: string;
  documentDate: string;
  currency: string;
  asOf: string;
  sides: Side[];
  status: ObligationStatus;
  reason: string;
  original: string | null; // agreed original amount, when both sides agree
  applied: string | null;
  open: string | null; // agreed open amount, only when matched
}

const sum = (xs: Iterable<bigint>) => { let s = 0n; for (const x of xs) s += x; return s; };
const keyOf = (debtor: string, creditor: string, doc: string) => `${debtor}>${creditor}#${doc}`;

export function normalizeRows(rows: BusinessRow[]): Claim[] {
  return rows.map((r) => ({
    owner: r.companyBin,
    debtor: r.direction === 'payable' ? r.companyBin : r.counterpartyBin,
    creditor: r.direction === 'payable' ? r.counterpartyBin : r.companyBin,
    documentNo: r.documentNo,
    documentDate: r.documentDate,
    asOf: r.asOf,
    currency: r.currency,
    units: r.units,
    line: r.line,
    counterpartyName: r.counterpartyName,
  }));
}

// Payments a company applied to one of its claims: unique txids whose memo carries the
// document's agreed token, paid to that document's creditor.
function appliedFor(claim: Claim, payments: DiscoveryPayment[], tokens: Record<string, string>) {
  const token = tokens[claim.documentNo];
  const seen = new Set<string>();
  let applied = 0n;
  for (const p of payments) {
    if (seen.has(p.txid)) continue;
    seen.add(p.txid);
    if (!token || ADVANCE_MEMO_RE.exec(p.memo)?.[1] !== token) continue;
    if (p.network !== NETWORK || !p.shielded || p.confirmations < 1 || p.recipientBin !== claim.creditor) continue;
    applied += BigInt(p.units);
  }
  return applied;
}

export interface MatchInput {
  directory: Company[];
  snapshots: Record<string, Claim[]>; // by owner BIN
  payments: Record<string, DiscoveryPayment[]>; // by owner BIN
  tokens: Record<string, string>; // document number -> agreed memo token
  settled?: string[]; // obligation keys closed by a confirmed settlement
}

export function matchClaims({ directory, snapshots, payments, tokens, settled = [] }: MatchInput): Obligation[] {
  const groups = new Map<string, Claim[]>();
  for (const claims of Object.values(snapshots)) {
    for (const c of claims) {
      const k = keyOf(c.debtor, c.creditor, c.documentNo);
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
  }
  const company = (bin: string) => directory.find((d) => d.bin === bin);
  const out: Obligation[] = [];
  for (const [key, claims] of groups) {
    const first = claims[0];
    const sides: Side[] = claims.map((c) => {
      const applied = appliedFor(c, payments[c.owner] ?? [], tokens);
      return { owner: c.owner, units: c.units, applied: applied.toString(), open: (BigInt(c.units) - applied).toString(), line: c.line, synthetic: c.synthetic };
    });
    const base = { key, debtor: first.debtor, creditor: first.creditor, documentNo: first.documentNo, documentDate: first.documentDate, currency: first.currency, asOf: first.asOf, sides, original: null, applied: null, open: null };
    const set = (status: ObligationStatus, reason: string, extra: Partial<Obligation> = {}) => out.push({ ...base, status, reason, ...extra });
    const owners = new Set(claims.map((c) => c.owner));
    const name = (bin: string) => company(bin)?.name ?? claims.find((c) => c.owner !== bin)?.counterpartyName ?? bin;

    if (owners.size !== claims.length) { set('excluded', 'Duplicate document in one ledger. Fix the export.'); continue; }
    if (claims.length > 2) { set('excluded', 'Ambiguous pair: more than two records for this document.'); continue; }
    if (sides.some((s) => BigInt(s.open) < 0n)) { set('excluded', 'Recorded payments exceed the document amount.'); continue; }
    if (claims.length === 1) {
      const other = first.owner === first.debtor ? first.creditor : first.debtor;
      const c = company(other);
      if (!c || c.status === 'invitation_pending') set('not_connected', `${name(other)} has not joined. Send an invitation to compare this document.`);
      else set('pending', `Waiting for ${c.name} to upload its ledger.`);
      continue;
    }
    const [a, b] = claims;
    const [sa, sb] = sides;
    if (a.currency !== b.currency || a.asOf !== b.asOf) { set('excluded', 'Different currency or cut-off date on the two sides.'); continue; }
    if (a.documentDate !== b.documentDate) { set('disputed', `Document dates differ (${a.documentDate} and ${b.documentDate}). Check manually.`); continue; }
    if (sa.units !== sb.units) {
      set('disputed', `Amounts differ by ${tazText(absDiff(sa.units, sb.units))} TAZ: ${name(a.owner)} ${tazText(sa.units)}, ${name(b.owner)} ${tazText(sb.units)}.`);
      continue;
    }
    if (sa.applied !== sb.applied) {
      const only = BigInt(sa.applied) > BigInt(sb.applied) ? a.owner : b.owner;
      set('disputed', `Earlier payment applied by ${name(only)} only. The other side must check its wallet.`, { original: sa.units });
      continue;
    }
    if (settled.includes(key)) { set('settled', 'Closed by a confirmed settlement.', { original: sa.units, applied: sa.applied, open: '0' }); continue; }
    set('matched', BigInt(sa.applied) > 0n ? 'Both ledgers agree, including the earlier payment.' : 'Both ledgers agree.', { original: sa.units, applied: sa.applied, open: sa.open });
  }
  return out.sort((x, y) => x.documentNo.localeCompare(y.documentNo));
}

function tazText(units: string) {
  return formatUnits(units).replace(/(\.\d{3}\d*?)0+$/, '$1');
}

function absDiff(x: string, y: string) {
  const d = BigInt(x) - BigInt(y);
  return (d < 0n ? -d : d).toString();
}

export interface Cycle { companies: [string, string, string]; edges: [Obligation, Obligation, Obligation]; ambiguous: string | null }

// Every directed triangle X -> Y -> Z -> X among matched obligations with an open balance.
// Rotations of one cycle are reported once; one document per edge in this version.
export function findTriangles(obligations: Obligation[]): Cycle[] {
  const live = obligations.filter((o) => o.status === 'matched' && o.open !== null && BigInt(o.open) > 0n);
  const edges = new Map<string, Obligation[]>();
  for (const o of live) edges.set(`${o.debtor}>${o.creditor}`, [...(edges.get(`${o.debtor}>${o.creditor}`) ?? []), o]);
  const nodes = [...new Set(live.flatMap((o) => [o.debtor, o.creditor]))].sort();
  const cycles: Cycle[] = [];
  for (const x of nodes) for (const y of nodes) for (const z of nodes) {
    if (x === y || y === z || x === z) continue;
    if (!(x < y && x < z)) continue; // canonical rotation: the smallest BIN first
    const e1 = edges.get(`${x}>${y}`), e2 = edges.get(`${y}>${z}`), e3 = edges.get(`${z}>${x}`);
    if (!e1 || !e2 || !e3) continue;
    const multi = [e1, e2, e3].find((e) => e.length > 1);
    cycles.push({
      companies: [x, y, z],
      edges: [e1[0], e2[0], e3[0]],
      ambiguous: multi ? `Several documents between the same two companies (${multi.map((o) => o.documentNo).join(', ')}). Choose one per edge.` : null,
    });
  }
  return cycles;
}

export interface OpportunityEdge { obligation: Obligation; original: string; applied: string; open: string; offset: string; remaining: string }

export interface Opportunity {
  id: string;
  inputsVersion: string;
  companies: [string, string, string];
  edges: OpportunityEdge[];
  offsetPerCompany: string; // m: the part of each company's payable cleared without a transfer
  nettedTotal: string; // 3m across the cycle, not a per-company saving
  originalTotal: string;
  paidTotal: string;
  openTotal: string;
  transferTotal: string;
  positions: Record<string, string>; // by BIN, net after the offset
  transfers: { from: string; to: string; units: string }[];
  executable: boolean;
  blockers: string[];
}

export function buildOpportunity(cycle: Cycle, directory: Company[], tokens: Record<string, string>, walletChecked: Record<string, boolean>): Opportunity {
  const opens = cycle.edges.map((o) => BigInt(o.open!));
  const m = opens.reduce((a, b) => (b < a ? b : a));
  const edges = cycle.edges.map((o): OpportunityEdge => ({
    obligation: o, original: o.original!, applied: o.applied!, open: o.open!, offset: m.toString(), remaining: (BigInt(o.open!) - m).toString(),
  }));
  const positions: Record<string, bigint> = Object.fromEntries(cycle.companies.map((c) => [c, 0n]));
  for (const e of edges) {
    positions[e.obligation.creditor] += BigInt(e.remaining);
    positions[e.obligation.debtor] -= BigInt(e.remaining);
  }
  const transfers = edges.filter((e) => BigInt(e.remaining) > 0n).map((e) => ({ from: e.obligation.debtor, to: e.obligation.creditor, units: e.remaining }));
  const role = (bin: string) => directory.find((d) => d.bin === bin)?.role ?? null;
  const byRole = Object.fromEntries(cycle.companies.map((c) => [role(c), c]));
  const blockers: string[] = [];
  if (cycle.ambiguous) blockers.push(cycle.ambiguous);
  if (!byRole.A || !byRole.B || !byRole.C) blockers.push('Preview only: the settlement roles of these companies are not agreed.');
  else {
    const [pa, pb, pc] = [positions[byRole.A], positions[byRole.B], positions[byRole.C]];
    const zero = pa === 0n && pb === 0n && pc === 0n;
    if (!zero && !(pa < 0n && pb > 0n && pc === 0n)) {
      blockers.push('Preview only: the remainder needs more than one transfer or another direction than the agreed one.');
    }
  }
  for (const e of edges) if (!tokens[e.obligation.documentNo]) blockers.push(`Preview only: no agreed payment token for ${e.obligation.documentNo}.`);
  const unchecked = cycle.companies.filter((c) => !walletChecked[c]);
  if (unchecked.length) blockers.push(`Estimate only: payments not yet checked by ${unchecked.map((c) => directory.find((d) => d.bin === c)?.name ?? c).join(', ')}.`);
  const docs = edges.map((e) => `${e.obligation.key}=${e.original}-${e.applied}`).join('|');
  const openTotal = sum(edges.map((e) => BigInt(e.open)));
  return {
    id: cycle.edges.map((o) => o.key).join('|'),
    inputsVersion: docs,
    companies: cycle.companies,
    edges,
    offsetPerCompany: m.toString(),
    nettedTotal: (3n * m).toString(),
    originalTotal: sum(edges.map((e) => BigInt(e.original))).toString(),
    paidTotal: sum(edges.map((e) => BigInt(e.applied))).toString(),
    openTotal: openTotal.toString(),
    transferTotal: sum(transfers.map((t) => BigInt(t.units))).toString(),
    positions: Object.fromEntries(Object.entries(positions).map(([k, v]) => [k, v.toString()])),
    transfers,
    executable: blockers.length === 0,
    blockers,
  };
}

export interface RoundInputs { invoices: Invoice[]; observations: Observation[] }

// Inputs of the existing ZN2 round: the three selected documents at their ORIGINAL
// amounts plus each side's own payment records, so reconcile() subtracts each payment
// exactly once. No other ledger row leaves the workspace.
export function toRoundInputs(opp: Opportunity, directory: Company[], tokens: Record<string, string>, payments: Record<string, DiscoveryPayment[]>): Record<Party, RoundInputs> {
  if (!opp.executable) throw new Error('OPPORTUNITY_NOT_EXECUTABLE');
  const role = (bin: string) => directory.find((d) => d.bin === bin)!.role!;
  const invoices: Invoice[] = opp.edges.map((e) => ({
    invoiceId: e.obligation.documentNo,
    from: role(e.obligation.debtor),
    to: role(e.obligation.creditor),
    units: e.original,
    token: tokens[e.obligation.documentNo],
  }));
  const out = {} as Record<Party, RoundInputs>;
  for (const bin of opp.companies) {
    const r = role(bin);
    const mine = invoices.filter((i) => i.from === r || i.to === r);
    const myTokens = new Set(mine.map((i) => i.token));
    const seen = new Set<string>();
    const observations = (payments[bin] ?? [])
      .filter((p) => { const t = ADVANCE_MEMO_RE.exec(p.memo)?.[1]; if (!t || !myTokens.has(t) || seen.has(p.txid)) return false; seen.add(p.txid); return true; })
      .map((p): Observation => ({ network: p.network, shielded: p.shielded, confirmations: p.confirmations, txid: p.txid, memo: p.memo, recipient: role(p.recipientBin), units: p.units }));
    // The round must reproduce exactly the position the workspace showed.
    const position = localPosition(r, mine, observations);
    if (position !== opp.positions[bin]) throw new Error(`ROUND_INPUT_MISMATCH: ${r} ${position} vs ${opp.positions[bin]}`);
    out[r] = { invoices: mine, observations };
  }
  return out;
}

// Per-company totals "per your ledger": what this company itself recorded, minus its own
// confirmed payments, with settled obligations closed.
export function ledgerTotals(owner: string, obligations: Obligation[]) {
  let payables = 0n, receivables = 0n;
  for (const o of obligations) {
    const side = o.sides.find((s) => s.owner === owner);
    if (!side) continue;
    const open = o.status === 'settled' ? 0n : BigInt(side.open);
    if (o.debtor === owner) payables += open; else receivables += open;
  }
  return { payables: payables.toString(), receivables: receivables.toString() };
}
