// Local check of an exported settlement record. It proves internal consistency only:
// the keys inside the file are self-presented, so their fingerprints must be compared
// with a trusted source before the record means anything to a third party.
import { PARTIES, type Party, type Plan } from './netting.js';
import { approvedMemo, fingerprint, planHash, positionMessage, receiptMismatches, receivedMessage, verifyMessage, type ReceivedFields } from './protocol.js';

export interface SettlementRecord {
  format: 'z-netting-record/1';
  roundId: string;
  network: string;
  mode: string;
  status: string;
  bAddress: string; // the address B signed with its position, also in a zero plan
  plan: Plan;
  planHash: string;
  publicKeys: Record<Party, string>;
  positionSignatures: Record<Party, string>;
  approvals: Record<Party, string>;
  payment: { txid: string } | null;
  receipt: { fields: ReceivedFields; method: string; signature: string } | null;
}

export async function verifyRecord(rec: SettlementRecord): Promise<{ ok: boolean; problems: string[]; fingerprints: Record<Party, string> }> {
  const problems: string[] = [];
  const fingerprints = {} as Record<Party, string>;
  const attempt = async (label: string, fn: () => Promise<boolean>) => {
    try { if (!(await fn())) problems.push(label); } catch (e) { problems.push(`${label} (${(e as Error).message})`); }
  };
  if (rec.format !== 'z-netting-record/1') return { ok: false, problems: ['unknown format'], fingerprints };
  for (const p of PARTIES) fingerprints[p] = await fingerprint(rec.publicKeys[p]).catch(() => 'invalid key');
  await attempt('plan hash', async () => (await planHash(rec.plan)) === rec.planHash);
  await attempt('round or network in plan', async () => rec.plan[1] === rec.network && rec.plan[2] === rec.roundId);
  if (rec.plan[4].length) await attempt('settlement address equals B signed address', async () => rec.plan[4][2] === rec.bAddress);
  // Unsigned labels must agree with signed content: the receipt method is signed by B,
  // and the status follows from whether the plan has a payment.
  await attempt('mode matches the signed receipt method', async () =>
    (rec.mode === 'simulation' || rec.mode === 'testnet') &&
    (!rec.receipt || rec.receipt.method === (rec.mode === 'simulation' ? 'simulation' : 'recipient_confirmed')));
  await attempt('status matches the plan', async () =>
    rec.status === (rec.plan[4].length ? 'recipient_confirmed' : 'closed_without_payment'));
  for (const [i, p] of PARTIES.entries()) {
    const row = rec.plan[3][i];
    const address = p === 'B' ? rec.bAddress : '';
    await attempt(`position signature ${p}`, () =>
      verifyMessage(rec.publicKeys[p], positionMessage({ network: rec.network, roundId: rec.roundId, role: p, position: row[2], address }), rec.positionSignatures[p]));
  }
  let memo: string | null = null;
  await attempt('approvals 3/3', async () => { memo = await approvedMemo(rec.plan, rec.approvals, rec.publicKeys); return true; });
  if (rec.plan[4].length) {
    await attempt('payment and receipt present', async () => !!rec.payment && !!rec.receipt);
    if (rec.payment && rec.receipt && memo) {
      const r = rec.receipt;
      await attempt('receipt signature B', () =>
        verifyMessage(rec.publicKeys.B, receivedMessage({ network: rec.network, roundId: rec.roundId, planHash: rec.planHash, txid: r.fields.txid, units: r.fields.units, memo: r.fields.memo, method: r.method }), r.signature));
      await attempt('receipt fields match plan', async () => (await receiptMismatches(rec.plan, rec.approvals, rec.publicKeys, rec.payment!.txid, r.fields)).length === 0);
    }
  }
  return { ok: problems.length === 0, problems, fingerprints };
}
