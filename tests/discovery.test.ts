import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALMATY_RESPONSE, AS_OF, DIRECTORY, tokensFrom } from '../client/src/business/demoData.js';
import { parseBusinessCsv } from '../client/src/ledger/businessImport.js';
import { parseInvoiceCsv } from '../client/src/ledger/csv.js';
import {
  buildOpportunity, findTriangles, ledgerTotals, matchClaims, normalizeRows, toRoundInputs,
  type Claim, type DiscoveryPayment,
} from '../shared/discovery.js';
import { makePlan, PARTIES, scenarioPositions, type Party } from '../shared/netting.js';

const A = '000000000001', B = '000000000002', C = '000000000003';
const profile = (bin: string) => DIRECTORY.find((d) => d.bin === bin)!;
const sample = (file: string) => readFileSync(`fixtures/business/${file}`, 'utf8');
const SAMPLES: Record<string, string> = { [A]: sample('A-Astana-Construction.csv'), [B]: sample('B-KazBeton.csv'), [C]: sample('C-TransLogistics.csv') };
const TOKENS = tokensFrom(PARTIES.flatMap((p: Party) => parseInvoiceCsv(p, readFileSync(`fixtures/${p}.csv`, 'utf8'))));

const advance = (owner: string): DiscoveryPayment => ({
  txid: 'a'.repeat(64), units: '400000', memo: `ZN2:P:${TOKENS['INV-01']}`, confirmations: 2, shielded: true,
  network: 'testnet', recipientBin: B, source: 'simulation',
});

function load(bin: string, text = SAMPLES[bin]): Claim[] {
  const r = parseBusinessCsv(text, profile(bin), AS_OF);
  expect(r.errors).toEqual([]);
  return normalizeRows(r.rows);
}

function world(opts: { texts?: Partial<Record<string, string>>; almaty?: boolean; paid?: string[]; checked?: string[]; settled?: string[]; only?: string[] } = {}) {
  const owners = opts.only ?? [A, B, C];
  const snapshots: Record<string, Claim[]> = Object.fromEntries(owners.map((b) => [b, load(b, opts.texts?.[b])]));
  if (opts.almaty !== false) snapshots[ALMATY_RESPONSE.owner] = [ALMATY_RESPONSE];
  const payments = Object.fromEntries((opts.paid ?? []).map((b) => [b, [advance(b)]]));
  const obligations = matchClaims({ directory: DIRECTORY, snapshots, payments, tokens: TOKENS, settled: opts.settled });
  const checked = Object.fromEntries((opts.checked ?? [A, B, C]).map((b) => [b, true]));
  const cycles = findTriangles(obligations);
  const opps = cycles.map((c) => buildOpportunity(c, DIRECTORY, TOKENS, checked));
  return { obligations, cycles, opps, payments };
}
const status = (os: ReturnType<typeof world>['obligations'], owner: string) =>
  Object.fromEntries(os.filter((o) => o.sides.some((s) => s.owner === owner)).map((o) => [o.documentNo, o.status]));

describe('business import', () => {
  it('reads the BOM sample: four rows, payables and receivables per the ledger', () => {
    const r = parseBusinessCsv(SAMPLES[A], profile(A), AS_OF);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.documentNo)).toEqual(['INV-01', 'INV-03', 'INV-04', 'INV-05']);
    expect(r.rows[0].counterpartyBin).toBe('000000000002'); // leading zeros kept
    expect(r.rows.map((x) => x.units)).toEqual(['10000000', '9000000', '2400000', '1600000']);
  });
  it('accepts semicolons, quotes, CRLF and reordered rows with the same result', () => {
    const lines = SAMPLES[A].replace(/^\uFEFF/, '').trim().split('\n');
    const semi = [lines[0], ...lines.slice(1).reverse()].map((l) => l.split(',').map((c) => `"${c}"`).join(';')).join('\r\n');
    const r = parseBusinessCsv(semi, profile(A), AS_OF);
    expect(r.errors).toEqual([]);
    expect(r.delimiter).toBe(';');
    expect(r.rows.map((x) => x.units).sort()).toEqual(['10000000', '1600000', '2400000', '9000000'].sort());
  });
  it('reports wrong owner, date, currency, negative amount and a lost leading zero by line', () => {
    const head = SAMPLES[A].replace(/^\uFEFF/, '').split('\n')[0];
    const bad = [head,
      '000000000002,2026-12-20,000000000003,X,D1,2026-12-01,payable,0.1,TAZ',
      '000000000001,2026-12-19,000000000003,X,D2,2026-12-01,payable,0.1,TAZ',
      '000000000001,2026-12-20,000000000003,X,D3,2026-12-01,payable,0.1,KZT',
      '000000000001,2026-12-20,000000000003,X,D4,2026-12-01,payable,-0.1,TAZ',
      '000000000001,2026-12-20,2,X,D5,2026-12-01,payable,0.1,TAZ',
      '000000000001,2026-12-20,000000000003,X,D6,2026-12-21,payable,0.1,TAZ',
    ].join('\n');
    const r = parseBusinessCsv(bad, profile(A), AS_OF);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(r.errors[0].message).toMatch(/does not match Astana Construction/);
    expect(r.errors[2].message).toMatch(/only TAZ/);
    expect(r.errors[3].message).toMatch(/negative/);
    expect(r.errors[4].message).toMatch(/12 digits/);
    expect(r.errors[5].message).toMatch(/after the cut-off/);
  });
});

describe('matching', () => {
  it('A sees 2 Matched, 1 Disputed, 1 Not connected; INV-02 only for B and C', () => {
    const { obligations } = world();
    expect(status(obligations, A)).toEqual({ 'INV-01': 'matched', 'INV-03': 'matched', 'INV-04': 'disputed', 'INV-05': 'not_connected' });
    expect(status(obligations, B)).toEqual({ 'INV-01': 'matched', 'INV-02': 'matched' });
    expect(status(obligations, C)).toEqual({ 'INV-02': 'matched', 'INV-03': 'matched' });
  });
  it('without the synthetic Almaty Steel response INV-04 is pending', () => {
    expect(status(world({ almaty: false }).obligations, A)['INV-04']).toBe('pending');
  });
  it('A totals: 0.124/0.106 after import, 0.120 after the advance, 0.024/0.016 after settlement', () => {
    expect(ledgerTotals(A, world().obligations)).toEqual({ payables: '12400000', receivables: '10600000' });
    expect(ledgerTotals(A, world({ paid: [A, B] }).obligations)).toEqual({ payables: '12000000', receivables: '10600000' });
    const keys = world({ paid: [A, B] }).opps[0].edges.map((e) => e.obligation.key);
    expect(ledgerTotals(A, world({ paid: [A, B], settled: keys }).obligations)).toEqual({ payables: '2400000', receivables: '1600000' });
  });
});

describe('cycle discovery', () => {
  it('three matched pairs give one cycle, not three rotations', () => {
    const { cycles } = world();
    expect(cycles).toHaveLength(1);
    expect(cycles[0].companies).toEqual([A, B, C]);
  });
  it('no INV-02 counterpart record means no opportunity; D and E never enter a round', () => {
    expect(world({ only: [A, B] }).cycles).toEqual([]);
    const opp = world().opps[0];
    expect(opp.companies).not.toContain('000000000004');
    expect(opp.edges.map((e) => e.obligation.documentNo).sort()).toEqual(['INV-01', 'INV-02', 'INV-03']);
  });
  it('before payments: estimate 0.010 left; offset per company is m, not 3m', () => {
    const opp = world().opps[0];
    expect(opp.transferTotal).toBe('1000000');
    expect(opp.offsetPerCompany).toBe('9000000');
    expect(opp.nettedTotal).toBe('27000000');
  });
  it('only B applied the advance: INV-01 disputed and no cycle', () => {
    const { obligations, cycles } = world({ paid: [B] });
    expect(status(obligations, A)['INV-01']).toBe('disputed');
    expect(obligations.find((o) => o.documentNo === 'INV-01')!.reason).toMatch(/KazBeton only/);
    expect(cycles).toEqual([]);
  });
  it('both applied: 0.096 open, 0.006 transfer, positions -600000/+600000/0, 97.83%', () => {
    const { opps, payments } = world({ paid: [A, B] });
    const opp = opps[0];
    expect(opp.edges[0].open).toBe('9600000');
    expect([opp.originalTotal, opp.paidTotal, opp.openTotal, opp.nettedTotal, opp.transferTotal]).toEqual(['28000000', '400000', '27600000', '27000000', '600000']);
    expect(opp.positions).toEqual({ [A]: '-600000', [B]: '600000', [C]: '0' });
    expect(opp.executable).toBe(true);
    const inputs = toRoundInputs(opp, DIRECTORY, TOKENS, payments);
    // The round reconciles original amounts plus each side's own record exactly once.
    expect(inputs.A.invoices.map((i) => [i.invoiceId, i.units])).toEqual([['INV-01', '10000000'], ['INV-03', '9000000']]);
    expect(inputs.C.observations).toEqual([]);
    const all = [...inputs.A.invoices, ...inputs.B.invoices.filter((i) => i.invoiceId === 'INV-02')];
    expect(scenarioPositions(all, { A: inputs.A.observations, B: inputs.B.observations })).toEqual({ A: '-600000', B: '600000', C: '0' });
  });
  it('applying the same TXID twice does not reduce the balance twice', () => {
    const once = world({ paid: [A, B] }).opps[0];
    const snapshots = Object.fromEntries([A, B, C].map((b) => [b, load(b)]));
    const twice = matchClaims({ directory: DIRECTORY, snapshots, payments: { [A]: [advance(A), advance(A)], [B]: [advance(B)] }, tokens: TOKENS });
    expect(twice.find((o) => o.documentNo === 'INV-01')!.open).toBe(once.edges[0].open);
  });
  it('INV-01 = 0.110 on both sides leaves 0.016 to pay, computed from the data', () => {
    const bump = (t: string) => t.replace('INV-01,2026-12-08,payable,0.100', 'INV-01,2026-12-08,payable,0.110').replace('INV-01,2026-12-08,receivable,0.100', 'INV-01,2026-12-08,receivable,0.110');
    const { opps, payments } = world({ paid: [A, B], texts: { [A]: bump(SAMPLES[A]), [B]: bump(SAMPLES[B]) } });
    expect(opps[0].transferTotal).toBe('1600000');
    const inputs = toRoundInputs(opps[0], DIRECTORY, TOKENS, payments);
    const all = [...inputs.A.invoices, ...inputs.B.invoices.filter((i) => i.invoiceId === 'INV-02')];
    const plan = makePlan('r1', scenarioPositions(all, { A: inputs.A.observations, B: inputs.B.observations }), { A: 'a'.repeat(64), B: 'b'.repeat(64), C: 'c'.repeat(64) }, 'utest1b');
    expect(plan[4][3]).toBe('1600000');
  });
  it('an advance of 0.010 on both sides gives a zero transfer', () => {
    const snapshots = Object.fromEntries([A, B, C].map((b) => [b, load(b)]));
    const full = (o: string) => ({ ...advance(o), units: '1000000' });
    const obligations = matchClaims({ directory: DIRECTORY, snapshots, payments: { [A]: [full(A)], [B]: [full(B)] }, tokens: TOKENS });
    const opp = buildOpportunity(findTriangles(obligations)[0], DIRECTORY, TOKENS, { [A]: true, [B]: true, [C]: true });
    expect([opp.transferTotal, opp.executable]).toEqual(['0', true]);
  });
  it('one amount changed on one side only is a dispute, never the smaller amount', () => {
    const { obligations, cycles } = world({ texts: { [A]: SAMPLES[A].replace('payable,0.100', 'payable,0.099') } });
    expect(status(obligations, A)['INV-01']).toBe('disputed');
    expect(cycles).toEqual([]);
  });
  it('unchecked wallets keep the opportunity as an estimate', () => {
    const opp = world({ checked: [A, B] }).opps[0];
    expect(opp.executable).toBe(false);
    expect(opp.blockers.join(' ')).toMatch(/Estimate only.*TransLogistics/);
  });
  it('a remainder needing two transfers is preview only', () => {
    const t = { [B]: SAMPLES[B].replace('INV-02,2026-12-09,payable,0.090', 'INV-02,2026-12-09,payable,0.095'), [C]: SAMPLES[C].replace('INV-02,2026-12-09,receivable,0.090', 'INV-02,2026-12-09,receivable,0.095') };
    const opp = world({ texts: t, paid: [A, B] }).opps[0];
    expect(opp.executable).toBe(false);
    expect(() => toRoundInputs(opp, DIRECTORY, TOKENS, {})).toThrow(/NOT_EXECUTABLE/);
  });
});
