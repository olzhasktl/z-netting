import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { SIMULATED_B_ADDRESS } from '../server/rounds.js';
import { verifyRecord, type SettlementRecord } from '../shared/record.js';
import { PARTIES, type Party, type Plan } from '../shared/netting.js';
import {
  approveMessage, exportPublicKey, generateIdentity, planHash, positionMessage, receivedMessage,
  rejectMessage, settlementMemo, signMessage,
} from '../shared/protocol.js';

const TESTNET_B = 'utest1configuredaddressforb';
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

async function harness(dbPath = ':memory:') {
  const app = buildApp({ dbPath, testnetBAddress: TESTNET_B });
  const call = async (method: 'GET' | 'POST', url: string, body?: unknown, invite?: string) => {
    const res = await app.inject({ method, url, payload: body as object, headers: invite ? { authorization: `Bearer ${invite}` } : {} });
    return { status: res.statusCode, body: res.json() };
  };
  return { app, call };
}

async function startRound(call: Awaited<ReturnType<typeof harness>>['call'], mode: 'simulation' | 'testnet' = 'testnet') {
  const created = (await call('POST', '/api/rounds', { mode })).body;
  const id: string = created.roundId;
  const pairs = {} as Record<Party, CryptoKeyPair>;
  for (const p of PARTIES) {
    pairs[p] = await generateIdentity();
    const r = await call('POST', `/api/rounds/${id}/join`, { invite: created.invites[p], publicKey: await exportPublicKey(pairs[p].publicKey) });
    expect(r.status).toBe(200);
  }
  const addr = mode === 'testnet' ? TESTNET_B : SIMULATED_B_ADDRESS;
  const submit = async (p: Party, position: string) => {
    const address = p === 'B' ? addr : '';
    const signature = await signMessage(pairs[p].privateKey, positionMessage({ network: 'testnet', roundId: id, role: p, position, address }));
    return call('POST', `/api/rounds/${id}/positions`, { position, address, signature }, created.invites[p]);
  };
  const decide = async (p: Party, hash: string, decision: 'approve' | 'reject' = 'approve') => {
    const build = decision === 'approve' ? approveMessage : rejectMessage;
    const signature = await signMessage(pairs[p].privateKey, build({ network: 'testnet', roundId: id, role: p, planHash: hash }));
    return call('POST', `/api/rounds/${id}/approvals`, { decision, planHash: hash, signature }, created.invites[p]);
  };
  const receipt = async (fields: Record<string, unknown>, hash: string, method = mode === 'simulation' ? 'simulation' : 'recipient_confirmed') => {
    const f = fields as { txid: string; units: string; memo: string };
    const signature = await signMessage(pairs.B.privateKey, receivedMessage({ network: 'testnet', roundId: id, planHash: hash, txid: f.txid, units: f.units, memo: f.memo, method }));
    return call('POST', `/api/rounds/${id}/receipt`, { fields, method, signature }, created.invites.B);
  };
  return { id, invites: created.invites as Record<Party, string>, pairs, addr, submit, decide, receipt };
}

async function toApproved(call: Awaited<ReturnType<typeof harness>>['call'], mode: 'simulation' | 'testnet' = 'testnet') {
  const r = await startRound(call, mode);
  await r.submit('A', '-600000');
  await r.submit('B', '600000');
  const view = (await r.submit('C', '0')).body;
  for (const p of PARTIES) expect((await r.decide(p, view.planHash)).status).toBe(200);
  const fields = { network: 'testnet', shielded: true, receiver: r.addr, memo: settlementMemo(view.planHash), units: '600000', txid: 'b'.repeat(64), confirmations: 1 };
  return { ...r, hash: view.planHash as string, plan: view.plan as Plan, fields };
}

describe('coordinator API', () => {
  it('runs the main path to Recipient confirmed', async () => {
    const { call } = await harness();
    const r = await toApproved(call);
    expect(await planHash(r.plan)).toBe(r.hash); // server hash equals the shared implementation
    expect((await call('GET', `/api/rounds/${r.id}`, undefined, r.invites.A)).body.status).toBe('approved');
    expect((await call('POST', `/api/rounds/${r.id}/payment`, { txid: r.fields.txid }, r.invites.A)).body.status).toBe('awaiting_recipient');
    const done = await r.receipt(r.fields, r.hash);
    expect(done.body.status).toBe('recipient_confirmed');
    const record = (await call('GET', `/api/rounds/${r.id}/export`, undefined, r.invites.C)).body;
    expect(record.receipt.method).toBe('recipient_confirmed');
    expect((await verifyRecord(record as SettlementRecord)).ok).toBe(true);
    const forged = structuredClone(record); forged.receipt.fields.units = '600001';
    expect((await verifyRecord(forged)).problems).toContain('receipt signature B');
    const moved = structuredClone(record); moved.plan[4][3] = '700000';
    const res = await verifyRecord(moved);
    expect(res.ok).toBe(false);
    expect(res.problems).toContain('plan hash');
    const relabelled = { ...structuredClone(record), mode: 'simulation' };
    expect((await verifyRecord(relabelled)).problems).toContain('mode matches the signed receipt method');
    const restatused = { ...structuredClone(record), status: 'closed_without_payment' };
    expect((await verifyRecord(restatused)).problems).toContain('status matches the plan');
  });

  it('builds the plan only after three positions and hides them until then', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    await r.submit('A', '-600000');
    const mid = (await call('GET', `/api/rounds/${r.id}`, undefined, r.invites.C)).body;
    expect(mid.plan).toBeNull();
    expect(mid.positions.A).toEqual({ submitted: true });
  });

  it('blocks payment with only 2 of 3 approvals', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    await r.submit('A', '-600000'); await r.submit('B', '600000');
    const hash = (await r.submit('C', '0')).body.planHash;
    await r.decide('A', hash); await r.decide('B', hash);
    const pay = await call('POST', `/api/rounds/${r.id}/payment`, { txid: 'b'.repeat(64) }, r.invites.A);
    expect(pay.body.error).toBe('NOT_APPROVED');
  });

  it('one rejection blocks the round', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    await r.submit('A', '-600000'); await r.submit('B', '600000');
    const hash = (await r.submit('C', '0')).body.planHash;
    expect((await r.decide('C', hash, 'reject')).body.status).toBe('rejected');
  });

  it('unbalanced positions are rejected with no plan', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    await r.submit('A', '-600001'); await r.submit('B', '600000');
    const v = (await r.submit('C', '0')).body;
    expect([v.status, v.reason, v.plan]).toEqual(['rejected', 'UNBALANCED', null]);
  });

  it('refuses a signature from another key, a stale plan hash and a changed position', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    const forged = await signMessage(r.pairs.C.privateKey, positionMessage({ network: 'testnet', roundId: r.id, role: 'A', position: '-600000', address: '' }));
    expect((await call('POST', `/api/rounds/${r.id}/positions`, { position: '-600000', address: '', signature: forged }, r.invites.A)).body.error).toBe('BAD_SIGNATURE');
    await r.submit('A', '-600000');
    expect((await r.submit('A', '-500000')).body.error).toBe('POSITION_ALREADY_SUBMITTED');
    await r.submit('B', '600000'); await r.submit('C', '0');
    expect((await r.decide('A', 'f'.repeat(64))).body.error).toBe('STALE_PLAN');
  });

  it('accepts only the configured address for B', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    const signature = await signMessage(r.pairs.B.privateKey, positionMessage({ network: 'testnet', roundId: r.id, role: 'B', position: '600000', address: 'utest1attacker' }));
    const res = await call('POST', `/api/rounds/${r.id}/positions`, { position: '600000', address: 'utest1attacker', signature }, r.invites.B);
    expect(res.body.error).toBe('ADDRESS_NOT_CONFIGURED');
  });

  it('wrong invite and key reuse are refused', async () => {
    const { call } = await harness();
    const created = (await call('POST', '/api/rounds', { mode: 'testnet' })).body;
    expect((await call('GET', `/api/rounds/${created.roundId}`, undefined, 'A-wrong')).status).toBe(403);
    const key = await exportPublicKey((await generateIdentity()).publicKey);
    await call('POST', `/api/rounds/${created.roundId}/join`, { invite: created.invites.A, publicKey: key });
    expect((await call('POST', `/api/rounds/${created.roundId}/join`, { invite: created.invites.B, publicKey: key })).body.error).toBe('KEY_REUSED');
  });

  it('mismatched receipt is Needs review, a corrected one confirms, a second one is not counted', async () => {
    const { call } = await harness();
    const r = await toApproved(call);
    await call('POST', `/api/rounds/${r.id}/payment`, { txid: r.fields.txid }, r.invites.A);
    const bad = await r.receipt({ ...r.fields, units: '599999' }, r.hash);
    expect([bad.body.status, bad.body.reason]).toEqual(['needs_review', 'amount']);
    const good = await r.receipt(r.fields, r.hash);
    expect(good.body.status).toBe('recipient_confirmed');
    expect((await r.receipt({ ...r.fields, confirmations: 2 }, r.hash)).body.error).toBe('ALREADY_CONFIRMED');
    expect((await r.receipt(r.fields, r.hash)).status).toBe(200); // identical repeat is idempotent
  });

  it('only A records the payment, and a TXID cannot settle two rounds', async () => {
    const { call } = await harness();
    const one = await toApproved(call);
    const two = await toApproved(call);
    expect((await call('POST', `/api/rounds/${one.id}/payment`, { txid: one.fields.txid }, one.invites.B)).body.error).toBe('ONLY_PAYER');
    await call('POST', `/api/rounds/${one.id}/payment`, { txid: one.fields.txid }, one.invites.A);
    expect((await call('POST', `/api/rounds/${one.id}/payment`, { txid: one.fields.txid }, one.invites.A)).status).toBe(200);
    expect((await call('POST', `/api/rounds/${two.id}/payment`, { txid: one.fields.txid }, two.invites.A)).body.error).toBe('TXID_USED_IN_OTHER_ROUND');
  });

  it('zero plan closes without payment after three approvals', async () => {
    const { call } = await harness();
    const r = await startRound(call);
    await r.submit('A', '0'); await r.submit('B', '0');
    const v = (await r.submit('C', '0')).body;
    expect(v.plan[4]).toEqual([]);
    for (const p of PARTIES) await r.decide(p, v.planHash);
    expect((await call('GET', `/api/rounds/${r.id}`, undefined, r.invites.A)).body.status).toBe('closed_without_payment');
  });

  it('simulation rounds must be labelled simulation in the receipt', async () => {
    const { call } = await harness();
    const r = await toApproved(call, 'simulation');
    await call('POST', `/api/rounds/${r.id}/payment`, { txid: r.fields.txid }, r.invites.A);
    expect((await r.receipt(r.fields, r.hash, 'recipient_confirmed')).body.error).toBe('BAD_METHOD');
    expect((await r.receipt(r.fields, r.hash)).body.status).toBe('recipient_confirmed');
  });

  it('keeps the round across a restart and does not offer payment again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zn-')); dirs.push(dir);
    const path = join(dir, 'db.sqlite');
    const first = await harness(path);
    const r = await toApproved(first.call);
    await first.call('POST', `/api/rounds/${r.id}/payment`, { txid: r.fields.txid }, r.invites.A);
    await first.app.close();
    const second = await harness(path);
    const v = (await second.call('GET', `/api/rounds/${r.id}`, undefined, r.invites.A)).body;
    expect([v.status, v.payment.txid]).toEqual(['awaiting_recipient', r.fields.txid]);
    await second.app.close();
  });

  it('coordinator view holds no invoice data', async () => {
    const { call } = await harness();
    const r = await toApproved(call);
    const text = JSON.stringify((await call('GET', `/api/rounds/${r.id}/coordinator`)).body);
    for (const s of ['INV-0', 'b3ccf605eaed66cfc36cb0cdcf394509', '10000000', '400000', 'ZN2:P:']) expect(text).not.toContain(s);
  });
});
