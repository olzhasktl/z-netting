import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseInvoiceCsv } from '../client/src/ledger/csv.js';
import { makePlan, PARTIES, reconcile, scenarioPositions, type Invoice, type Observation, type Party } from '../shared/netting.js';
import {
  approveMessage, approvedMemo, checkReceipt, exportPublicKey, fingerprint, generateIdentity,
  planHash, positionMessage, receiptMismatches, signMessage, verifyMessage,
} from '../shared/protocol.js';
import { parsePaymentUri, paymentUri } from '../shared/zip321.js';

const fixture = (p: Party) => parseInvoiceCsv(p, readFileSync(`fixtures/${p}.csv`, 'utf8'));
const all: Invoice[] = [...fixture('A'), ...fixture('B').filter((i) => i.invoiceId === 'INV-02')];
const ADDR = 'utest1simulatedaddressforb';

const prior: Observation = {
  network: 'testnet', shielded: true, confirmations: 2, recipient: 'B',
  txid: 'a'.repeat(64), memo: 'ZN2:P:b3ccf605eaed66cfc36cb0cdcf394509', units: '400000',
};

async function setup() {
  const pairs = {} as Record<Party, CryptoKeyPair>;
  const keys = {} as Record<Party, string>;
  const roster = {} as Record<Party, string>;
  for (const p of PARTIES) {
    pairs[p] = await generateIdentity();
    keys[p] = await exportPublicKey(pairs[p].publicKey);
    roster[p] = await fingerprint(keys[p]);
  }
  const construct = (a: Observation[], b: Observation[], round = 'demo-2', receiver = ADDR) =>
    makePlan(round, scenarioPositions(all, { A: a, B: b }), roster, receiver);
  const approve = async (plan: ReturnType<typeof construct>) => {
    const hash = await planHash(plan);
    const out = {} as Record<Party, string>;
    for (const p of PARTIES) out[p] = await signMessage(pairs[p].privateKey, approveMessage({ network: plan[1], roundId: plan[2], role: p, planHash: hash }));
    return out;
  };
  return { pairs, keys, roster, construct, approve };
}

describe('netting', () => {
  it('initial preview: A pays B 0.010 before reconciliation', async () => {
    const { construct } = await setup();
    expect(construct([], [])[4]).toEqual(['A', 'B', ADDR, '1000000']);
  });
  it('partial payment reconciled by A and B leaves 0.006', () => {
    expect(scenarioPositions(all, { A: [prior], B: [prior] })).toEqual({ A: '-600000', B: '600000', C: '0' });
  });
  it('one-sided receipt is UNBALANCED', async () => {
    const { construct } = await setup();
    expect(() => construct([], [prior])).toThrow(/UNBALANCED/);
  });
  it('duplicate observation is refused', async () => {
    const { construct } = await setup();
    expect(() => construct([prior, prior], [])).toThrow(/DUPLICATE/);
  });
  it('pending observation is refused', async () => {
    const { construct } = await setup();
    expect(() => construct([{ ...prior, confirmations: 0 }], [])).toThrow(/PENDING/);
  });
  it('unknown invoice token is refused', async () => {
    const { construct } = await setup();
    expect(() => construct([{ ...prior, memo: 'ZN2:P:bad' }], [])).toThrow(/UNMATCHED/);
  });
  it('overpayment is refused', async () => {
    const { construct } = await setup();
    expect(() => construct([{ ...prior, units: '10000001' }], [])).toThrow(/OVERPAID/);
  });
  it('wrong network is refused', async () => {
    const { construct } = await setup();
    expect(() => construct([{ ...prior, network: 'mainnet' }], [])).toThrow(/WRONG_NETWORK/);
  });
  it('re-reading the same history recomputes from the original file', () => {
    const once = reconcile('A', fixture('A'), [prior]);
    const again = reconcile('A', fixture('A'), [prior]);
    expect(again).toEqual(once);
    expect(once.open.find((i) => i.invoiceId === 'INV-01')?.open).toBe('9600000');
  });
  it('two debtors or a reversed direction is UNSUPPORTED_DIRECTION', async () => {
    const { roster } = await setup();
    expect(() => makePlan('r', { A: '-500', B: '-500', C: '1000' }, roster, ADDR)).toThrow(/UNSUPPORTED_DIRECTION/);
    expect(() => makePlan('r', { A: '500', B: '-500', C: '0' }, roster, ADDR)).toThrow(/UNSUPPORTED_DIRECTION/);
  });
  it('one atomic unit off is UNBALANCED', async () => {
    const { roster } = await setup();
    expect(() => makePlan('r', { A: '-600001', B: '600000', C: '0' }, roster, ADDR)).toThrow(/UNBALANCED/);
  });
});

describe('approvals and memo', () => {
  it('advance of 0.010 closes the round with no payment', async () => {
    const { construct, approve, keys } = await setup();
    const full = { ...prior, units: '1000000' };
    const zero = construct([full], [full], 'demo-3');
    expect(zero[4]).toEqual([]);
    expect(await approvedMemo(zero, await approve(zero), keys)).toBeNull();
  });
  it('missing approval blocks the payment', async () => {
    const { construct, approve, keys } = await setup();
    const plan = construct([prior], [prior]);
    await expect(approvedMemo(plan, { ...(await approve(plan)), C: null }, keys)).rejects.toThrow(/INVALID_APPROVAL/);
  });
  it('approvals of a stale plan are refused', async () => {
    const { construct, approve, keys } = await setup();
    const plan = construct([prior], [prior]);
    const old = construct([], [], 'demo-1');
    await expect(approvedMemo(plan, await approve(old), keys)).rejects.toThrow(/INVALID_APPROVAL/);
  });
  it('tampered amount or address breaks every signature', async () => {
    const { construct, approve, keys } = await setup();
    const plan = construct([prior], [prior]);
    const approvals = await approve(plan);
    const amount = structuredClone(plan); (amount[4] as string[])[3] = '600001';
    const address = structuredClone(plan); (address[4] as string[])[2] = 'utest1attacker';
    await expect(approvedMemo(amount, approvals, keys)).rejects.toThrow(/INVALID_APPROVAL/);
    await expect(approvedMemo(address, approvals, keys)).rejects.toThrow(/INVALID_APPROVAL/);
  });
  it('a key that is not pinned in the plan is refused', async () => {
    const { construct, approve, keys } = await setup();
    const plan = construct([prior], [prior]);
    const other = await exportPublicKey((await generateIdentity()).publicKey);
    await expect(approvedMemo(plan, await approve(plan), { ...keys, B: other })).rejects.toThrow(/KEY_MISMATCH/);
  });
  it('position signature covers role, amount and address', async () => {
    const { pairs, keys } = await setup();
    const msg = { network: 'testnet', roundId: 'r1', role: 'B' as const, position: '600000', address: ADDR };
    const sig = await signMessage(pairs.B.privateKey, positionMessage(msg));
    expect(await verifyMessage(keys.B, positionMessage(msg), sig)).toBe(true);
    expect(await verifyMessage(keys.B, positionMessage({ ...msg, position: '600001' }), sig)).toBe(false);
    expect(await verifyMessage(keys.B, positionMessage({ ...msg, address: 'utest1other' }), sig)).toBe(false);
    expect(await verifyMessage(keys.A, positionMessage(msg), sig)).toBe(false);
  });
  it('the plan carries no invoice ids, tokens or earlier payments', async () => {
    const { construct } = await setup();
    const text = JSON.stringify(construct([prior], [prior]));
    for (const secret of [prior.txid, 'b3ccf605eaed66cfc36cb0cdcf394509', 'INV-01', '400000', '10000000']) expect(text).not.toContain(secret);
  });
});

describe('settlement receipt', () => {
  async function settled() {
    const s = await setup();
    const plan = s.construct([prior], [prior]);
    const approvals = await s.approve(plan);
    const memo = (await approvedMemo(plan, approvals, s.keys))!;
    const fields = { network: 'testnet', shielded: true, receiver: ADDR, memo, units: '600000', txid: 'b'.repeat(64), confirmations: 1 };
    return { ...s, plan, approvals, memo, fields };
  }
  it('matching fields return FIELDS_MATCH_ONLY, not a chain verification', async () => {
    const { plan, approvals, keys, fields } = await settled();
    expect(await checkReceipt(plan, approvals, keys, fields.txid, fields)).toBe('FIELDS_MATCH_ONLY');
  });
  it('advance memo, wrong amount, zero confirmations or other txid need review', async () => {
    const { plan, approvals, keys, fields } = await settled();
    const bad = (patch: object) => receiptMismatches(plan, approvals, keys, fields.txid, { ...fields, ...patch });
    expect(await bad({ memo: prior.memo })).toEqual(['memo']);
    expect(await bad({ units: '1000000' })).toEqual(['amount']);
    expect(await bad({ units: '599999' })).toEqual(['amount']);
    expect(await bad({ confirmations: 0 })).toEqual(['confirmations']);
    expect(await bad({ txid: 'c'.repeat(64) })).toEqual(['txid']);
    await expect(checkReceipt(plan, approvals, keys, fields.txid, { ...fields, memo: prior.memo })).rejects.toThrow(/NEEDS_REVIEW/);
  });
  it('ZIP-321 request decodes back to the exact address, amount and memo', async () => {
    const { plan, memo } = await settled();
    const uri = paymentUri(ADDR, '600000', memo);
    expect(uri).toContain('amount=0.00600000');
    expect(uri).not.toMatch(/=$/);
    expect(parsePaymentUri(uri)).toEqual({ address: ADDR, units: plan[4][3], memo });
    expect(memo).toMatch(/^ZN2:S:[0-9a-f]{64}$/);
  });
});

describe('local CSV', () => {
  const head = 'invoice_id,debtor,creditor,amount_atomic,token\n';
  const row = 'INV-01,A,B,10000000,b3ccf605eaed66cfc36cb0cdcf394509\n';
  it('accepts the fixtures', () => {
    expect(fixture('A')).toHaveLength(2);
    expect(fixture('C')).toHaveLength(2);
  });
  it('rejects duplicate rows, negative amounts, foreign and self invoices', () => {
    expect(() => parseInvoiceCsv('A', head + row + row)).toThrow(/DUPLICATE_INVOICE/);
    expect(() => parseInvoiceCsv('A', head + row.replace('10000000', '-5'))).toThrow(/BAD_AMOUNT/);
    expect(() => parseInvoiceCsv('C', head + row)).toThrow(/FOREIGN_INVOICE/);
    expect(() => parseInvoiceCsv('A', head + row.replace('A,B', 'A,A'))).toThrow(/SELF_DEBT/);
    expect(() => parseInvoiceCsv('A', head + row.replace('10000000', ''))).toThrow(/EMPTY_FIELD/);
  });
});
