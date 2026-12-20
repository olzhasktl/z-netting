// Coordinator state machine. It holds net positions, pinned app keys, the plan,
// signatures and the final receipt. It never receives invoices, tokens or advances.
import { createHash, randomBytes } from 'node:crypto';
import { canonicalBytes, isHex64, utf8, type Canonical } from '../shared/encoding.js';
import { makePlan, NettingError, NETWORK, PARTIES, POSITION_RE, type Party, type Plan } from '../shared/netting.js';
import {
  approveMessage, fingerprint, importPublicKey, positionMessage, receiptMismatches, receivedMessage,
  rejectMessage, verifyMessage, type ReceivedFields,
} from '../shared/protocol.js';
import { tx, type Db } from './db.js';

export const SIMULATED_B_ADDRESS = 'utestsimulationonlynotarealaddress';

export type Mode = 'simulation' | 'testnet';
export type Status =
  | 'collecting' | 'review' | 'approved' | 'awaiting_recipient' | 'recipient_confirmed'
  | 'rejected' | 'needs_review' | 'closed_without_payment';

export class ApiError extends Error {
  constructor(public status: number, public code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

const fail = (status: number, code: string, detail?: string): never => {
  throw new ApiError(status, code, detail);
};

const now = () => new Date().toISOString();
const token = (n: number) => randomBytes(n).toString('base64url');
const hashPlan = (plan: Plan) => createHash('sha256').update(canonicalBytes(plan as unknown as Canonical)).digest('hex');

interface RoundRow {
  id: string; network: string; mode: Mode; b_address: string; status: Status; reason: string | null;
  plan_json: string | null; plan_hash: string | null; created_at: string;
}
interface MemberRow { role: Party; public_key: string | null; fingerprint: string | null; joined_at: string | null }
interface PositionRow { role: Party; position: string; address: string; signature: string }
interface ApprovalRow { role: Party; decision: 'approve' | 'reject'; plan_hash: string; signature: string }
interface PaymentRow { txid: string; network: string; recorded_at: string }
interface ReceiptRow { fields_json: string; method: string; signature: string; mismatches: string; recorded_at: string }

export interface ServiceConfig {
  testnetBAddress: string | null; // B's verified testnet address, set before the demo
}

export function createRoundsService(db: Db, config: ServiceConfig) {
  const q = {
    round: db.prepare('SELECT * FROM rounds WHERE id = ?'),
    members: db.prepare('SELECT role, public_key, fingerprint, joined_at FROM members WHERE round_id = ? ORDER BY role'),
    memberByInvite: db.prepare('SELECT role, public_key FROM members WHERE round_id = ? AND invite_hash = ?'),
    positions: db.prepare('SELECT role, position, address, signature FROM positions WHERE round_id = ? ORDER BY role'),
    approvals: db.prepare('SELECT role, decision, plan_hash, signature FROM approvals WHERE round_id = ? ORDER BY role'),
    payment: db.prepare('SELECT txid, network, recorded_at FROM payments WHERE round_id = ?'),
    receipt: db.prepare('SELECT fields_json, method, signature, mismatches, recorded_at FROM receipts WHERE round_id = ?'),
    setStatus: db.prepare('UPDATE rounds SET status = ?, reason = ? WHERE id = ?'),
  };

  const loadRound = (id: string): RoundRow => (q.round.get(id) as RoundRow | undefined) ?? fail(404, 'ROUND_NOT_FOUND');
  const members = (id: string) => q.members.all(id) as unknown as MemberRow[];
  const positions = (id: string) => q.positions.all(id) as unknown as PositionRow[];
  const approvals = (id: string) => q.approvals.all(id) as unknown as ApprovalRow[];
  const keysOf = (id: string) => Object.fromEntries(members(id).map((m) => [m.role, m.public_key])) as Record<Party, string>;
  const inviteHash = (invite: string) => createHash('sha256').update(utf8(invite)).digest('hex');

  function createRound(mode: Mode) {
    if (mode === 'testnet' && !config.testnetBAddress) fail(400, 'TESTNET_ADDRESS_NOT_CONFIGURED');
    const id = token(12);
    const invites = Object.fromEntries(PARTIES.map((p) => [p, `${p}-${token(18)}`])) as Record<Party, string>;
    tx(db, () => {
      db.prepare('INSERT INTO rounds (id, network, mode, b_address, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, NETWORK, mode, mode === 'testnet' ? config.testnetBAddress! : SIMULATED_B_ADDRESS, 'collecting', now());
      const ins = db.prepare('INSERT INTO members (round_id, role, invite_hash) VALUES (?, ?, ?)');
      for (const p of PARTIES) ins.run(id, p, inviteHash(invites[p]));
    });
    return { roundId: id, network: NETWORK, mode, invites };
  }

  // The invite is the participant's bearer secret for this round.
  function authenticate(roundId: string, invite: string | undefined): Party {
    loadRound(roundId);
    if (!invite) fail(401, 'NO_INVITE');
    const m = q.memberByInvite.get(roundId, inviteHash(invite!)) as { role: Party } | undefined;
    return m?.role ?? fail(403, 'BAD_INVITE');
  }

  async function join(roundId: string, invite: string, publicKey: string) {
    const role = authenticate(roundId, invite);
    try { await importPublicKey(publicKey); } catch { fail(400, 'BAD_PUBLIC_KEY'); }
    const fp = await fingerprint(publicKey);
    tx(db, () => {
      const round = loadRound(roundId);
      const all = members(roundId);
      const me = all.find((m) => m.role === role)!;
      if (me.public_key === publicKey) return; // identical repeat
      if (me.public_key) fail(409, 'KEY_ALREADY_PINNED', 'a new key needs a new round');
      if (round.status !== 'collecting') fail(409, 'ROUND_CLOSED');
      if (all.some((m) => m.fingerprint === fp)) fail(409, 'KEY_REUSED', 'each company needs its own key');
      db.prepare('UPDATE members SET public_key = ?, fingerprint = ?, joined_at = ? WHERE round_id = ? AND role = ?')
        .run(publicKey, fp, now(), roundId, role);
    });
    return { role, fingerprint: fp };
  }

  async function submitPosition(roundId: string, role: Party, body: { position: string; address: string; signature: string }) {
    const round = loadRound(roundId);
    const keys = keysOf(roundId);
    if (PARTIES.some((p) => !keys[p])) fail(409, 'ROSTER_INCOMPLETE');
    if (!POSITION_RE.test(body.position)) fail(400, 'BAD_POSITION');
    // Only the address configured before the demo is accepted, never one inferred from a prefix.
    const expected = role === 'B' ? round.b_address : '';
    if (body.address !== expected) fail(400, role === 'B' ? 'ADDRESS_NOT_CONFIGURED' : 'UNEXPECTED_ADDRESS');
    const msg = positionMessage({ network: round.network, roundId, role, position: body.position, address: body.address });
    if (!(await verifyMessage(keys[role], msg, body.signature))) fail(400, 'BAD_SIGNATURE');

    tx(db, () => {
      const r = loadRound(roundId);
      const existing = positions(roundId).find((p) => p.role === role);
      if (existing) {
        // Signatures are randomized, so an identical repeat is judged by the signed content.
        if (existing.position === body.position && existing.address === body.address) return;
        fail(409, 'POSITION_ALREADY_SUBMITTED', 'a change needs a new round');
      }
      if (r.status !== 'collecting') fail(409, 'ROUND_CLOSED');
      db.prepare('INSERT INTO positions (round_id, role, position, address, signature) VALUES (?, ?, ?, ?, ?)')
        .run(roundId, role, body.position, body.address, body.signature);
      const all = positions(roundId);
      if (all.length < 3) return;
      const byRole = Object.fromEntries(all.map((p) => [p.role, p.position])) as Record<Party, string>;
      const roster = Object.fromEntries(members(roundId).map((m) => [m.role, m.fingerprint])) as Record<Party, string>;
      try {
        const plan = makePlan(roundId, byRole, roster, r.b_address);
        db.prepare('UPDATE rounds SET status = ?, plan_json = ?, plan_hash = ? WHERE id = ?')
          .run('review', JSON.stringify(plan), hashPlan(plan), roundId);
      } catch (e) {
        if (!(e instanceof NettingError)) throw e;
        q.setStatus.run('rejected', e.code, roundId);
      }
    });
    return view(roundId, role);
  }

  async function submitApproval(roundId: string, role: Party, body: { decision: 'approve' | 'reject'; planHash: string; signature: string }) {
    const round = loadRound(roundId);
    if (!round.plan_hash) fail(409, 'NO_PLAN');
    if (body.planHash !== round.plan_hash) fail(409, 'STALE_PLAN');
    const build = body.decision === 'approve' ? approveMessage : rejectMessage;
    const msg = build({ network: round.network, roundId, role, planHash: round.plan_hash! });
    if (!(await verifyMessage(keysOf(roundId)[role], msg, body.signature))) fail(400, 'BAD_SIGNATURE');

    tx(db, () => {
      const r = loadRound(roundId);
      const existing = approvals(roundId).find((a) => a.role === role);
      if (existing) {
        if (existing.decision === body.decision) return;
        fail(409, 'ALREADY_DECIDED', 'one decision per party per round');
      }
      if (r.status !== 'review') fail(409, 'ROUND_CLOSED');
      db.prepare('INSERT INTO approvals (round_id, role, decision, plan_hash, signature) VALUES (?, ?, ?, ?, ?)')
        .run(roundId, role, body.decision, body.planHash, body.signature);
      if (body.decision === 'reject') return q.setStatus.run('rejected', `REJECTED_BY_${role}`, roundId);
      const all = approvals(roundId);
      if (all.length === 3 && all.every((a) => a.decision === 'approve')) {
        const plan = JSON.parse(r.plan_json!) as Plan;
        q.setStatus.run(plan[4].length ? 'approved' : 'closed_without_payment', null, roundId);
      }
    });
    return view(roundId, role);
  }

  // Records the TXID that A typed in. This call never moves money.
  function recordPayment(roundId: string, role: Party, body: { txid: string }) {
    if (role !== 'A') fail(403, 'ONLY_PAYER');
    if (!isHex64(body.txid)) fail(400, 'BAD_TXID_FORMAT');
    tx(db, () => {
      const r = loadRound(roundId);
      const existing = q.payment.get(roundId) as PaymentRow | undefined;
      if (existing) {
        if (existing.txid === body.txid) return;
        fail(409, 'PAYMENT_ALREADY_RECORDED');
      }
      if (r.status !== 'approved') fail(409, 'NOT_APPROVED');
      const used = db.prepare('SELECT round_id FROM payments WHERE network = ? AND txid = ?').get(r.network, body.txid);
      if (used) fail(409, 'TXID_USED_IN_OTHER_ROUND');
      db.prepare('INSERT INTO payments (round_id, network, txid, recorded_at) VALUES (?, ?, ?, ?)').run(roundId, r.network, body.txid, now());
      q.setStatus.run('awaiting_recipient', null, roundId);
    });
    return view(roundId, role);
  }

  async function submitReceipt(roundId: string, role: Party, body: { fields: ReceivedFields; method: string; signature: string }) {
    if (role !== 'B') fail(403, 'ONLY_RECIPIENT');
    const round = loadRound(roundId);
    const payment = q.payment.get(roundId) as PaymentRow | undefined;
    if (!payment || !round.plan_json) fail(409, 'NO_PAYMENT');
    const expectedMethod = round.mode === 'simulation' ? 'simulation' : 'recipient_confirmed';
    if (body.method !== expectedMethod) fail(400, 'BAD_METHOD', `expected ${expectedMethod}`);
    const f = body.fields;
    const msg = receivedMessage({ network: round.network, roundId, planHash: round.plan_hash!, txid: f.txid, units: f.units, memo: f.memo, method: body.method });
    const keys = keysOf(roundId);
    if (!(await verifyMessage(keys.B, msg, body.signature))) fail(400, 'BAD_SIGNATURE');
    const plan = JSON.parse(round.plan_json!) as Plan;
    const sigs = Object.fromEntries(approvals(roundId).map((a) => [a.role, a.signature]));
    const mismatches = await receiptMismatches(plan, sigs, keys, payment!.txid, f);

    tx(db, () => {
      const r = loadRound(roundId);
      const existing = q.receipt.get(roundId) as ReceiptRow | undefined;
      if (r.status === 'recipient_confirmed') {
        if (existing && existing.fields_json === JSON.stringify(f) && existing.method === body.method) return;
        fail(409, 'ALREADY_CONFIRMED');
      }
      if (r.status !== 'awaiting_recipient' && r.status !== 'needs_review') fail(409, 'NOT_AWAITING_RECIPIENT');
      db.prepare(`INSERT INTO receipts (round_id, fields_json, method, signature, mismatches, recorded_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(round_id) DO UPDATE SET fields_json = excluded.fields_json, method = excluded.method,
        signature = excluded.signature, mismatches = excluded.mismatches, recorded_at = excluded.recorded_at`)
        .run(roundId, JSON.stringify(f), body.method, body.signature, mismatches.join(','), now());
      q.setStatus.run(mismatches.length ? 'needs_review' : 'recipient_confirmed', mismatches.length ? mismatches.join(',') : null, roundId);
    });
    return view(roundId, role);
  }

  // Everything the coordinator holds about a round. The UI shows this raw object in
  // "What the coordinator sees" so the absence of invoices is visible.
  function view(roundId: string, you: Party | null = null) {
    const r = loadRound(roundId);
    const planned = r.status !== 'collecting';
    const pos = positions(roundId);
    const payment = q.payment.get(roundId) as PaymentRow | undefined;
    const receipt = q.receipt.get(roundId) as ReceiptRow | undefined;
    return {
      roundId: r.id, network: r.network, mode: r.mode, status: r.status, reason: r.reason, you,
      bAddress: r.b_address,
      members: Object.fromEntries(members(roundId).map((m) => [m.role, { joined: !!m.public_key, publicKey: m.public_key, fingerprint: m.fingerprint }])),
      // Positions are revealed to the participants only once all three are in.
      positions: Object.fromEntries(PARTIES.map((p) => {
        const row = pos.find((x) => x.role === p);
        return [p, row ? (planned ? { submitted: true, position: row.position, address: row.address, signature: row.signature } : { submitted: true }) : { submitted: false }];
      })),
      plan: r.plan_json ? (JSON.parse(r.plan_json) as Plan) : null,
      planHash: r.plan_hash,
      approvals: Object.fromEntries(approvals(roundId).map((a) => [a.role, { decision: a.decision, signature: a.signature }])),
      payment: payment ? { txid: payment.txid, recordedAt: payment.recorded_at } : null,
      receipt: receipt ? { fields: JSON.parse(receipt.fields_json) as ReceivedFields, method: receipt.method, signature: receipt.signature, mismatches: receipt.mismatches ? receipt.mismatches.split(',') : [] } : null,
      createdAt: r.created_at,
    };
  }

  function exportRecord(roundId: string) {
    const v = view(roundId);
    if (v.status !== 'recipient_confirmed' && v.status !== 'closed_without_payment') fail(409, 'NOT_FINISHED');
    return {
      format: 'z-netting-record/1',
      roundId: v.roundId, network: v.network, mode: v.mode, status: v.status, bAddress: v.bAddress,
      plan: v.plan, planHash: v.planHash,
      publicKeys: Object.fromEntries(PARTIES.map((p) => [p, v.members[p].publicKey])),
      positionSignatures: Object.fromEntries(PARTIES.map((p) => [p, (v.positions[p] as { signature?: string }).signature])),
      approvals: Object.fromEntries(PARTIES.map((p) => [p, v.approvals[p]?.signature])),
      payment: v.payment ? { txid: v.payment.txid } : null,
      receipt: v.receipt ? { fields: v.receipt.fields, method: v.receipt.method, signature: v.receipt.signature } : null,
    };
  }

  return { createRound, authenticate, join, submitPosition, submitApproval, recordPayment, submitReceipt, view, exportRecord };
}

export type RoundsService = ReturnType<typeof createRoundsService>;
