// Signed messages and plan verification. Web Crypto ECDSA P-256 on both sides, so the
// browser and Node produce and accept the same 64-byte (r||s) signatures.
import { canonicalBytes, fromBase64Url, isHex64, sha256Hex, toBase64Url, type Canonical } from './encoding.js';
import { ensure, NETWORK, PARTIES, type Party, type Plan } from './netting.js';

const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIG = { name: 'ECDSA', hash: 'SHA-256' } as const;

export const planHash = (plan: Plan): Promise<string> => sha256Hex(canonicalBytes(plan as unknown as Canonical));
export const settlementMemo = (hash: string): string => `ZN2:S:${hash}`;
export const advanceMemo = (token: string): string => `ZN2:P:${token}`;

// The private key is created non-extractable so it can live in IndexedDB but never
// leave the browser as bytes. Public keys are always exportable.
export const generateIdentity = (): Promise<CryptoKeyPair> =>
  crypto.subtle.generateKey(ALG, false, ['sign', 'verify']) as Promise<CryptoKeyPair>;

export async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', key)));
}

export const importPublicKey = (spki: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('spki', fromBase64Url(spki) as BufferSource, ALG, true, ['verify']);

export const fingerprint = (spki: string): Promise<string> => sha256Hex(fromBase64Url(spki));

export type Message = string[];

export const positionMessage = (m: { network: string; roundId: string; role: Party; position: string; address?: string }): Message =>
  ['ZN2', 'POSITION', m.network, m.roundId, m.role, m.position, m.address ?? ''];

export const approveMessage = (m: { network: string; roundId: string; role: Party; planHash: string }): Message =>
  ['ZN2', 'APPROVE', m.network, m.roundId, m.role, m.planHash];

export const rejectMessage = (m: { network: string; roundId: string; role: Party; planHash: string }): Message =>
  ['ZN2', 'REJECT', m.network, m.roundId, m.role, m.planHash];

export const receivedMessage = (m: { network: string; roundId: string; planHash: string; txid: string; units: string; memo: string; method: string }): Message =>
  ['ZN2', 'RECEIVED', m.network, m.roundId, 'B', m.planHash, m.txid, m.units, m.memo, m.method];

export async function signMessage(privateKey: CryptoKey, message: Message): Promise<string> {
  const sig = await crypto.subtle.sign(SIG, privateKey, canonicalBytes(message) as BufferSource);
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyMessage(spki: string, message: Message, signature: string): Promise<boolean> {
  try {
    const key = await importPublicKey(spki);
    return await crypto.subtle.verify(SIG, key, fromBase64Url(signature) as BufferSource, canonicalBytes(message) as BufferSource);
  } catch {
    return false;
  }
}

export type Approvals = Partial<Record<Party, string | null>>;

// Checks that the plan names the pinned keys and that all three parties signed this
// exact plan. Returns the plan hash; any change to the plan changes the hash.
export async function verifyApprovals(plan: Plan, approvals: Approvals, keys: Record<Party, string>): Promise<string> {
  ensure(plan[0] === 'ZN2' && plan[1] === NETWORK, 'WRONG_NETWORK');
  const hash = await planHash(plan);
  for (const [i, role] of PARTIES.entries()) {
    const row = plan[3][i];
    ensure(row && row[0] === role && row[1] === (await fingerprint(keys[role])), 'KEY_MISMATCH', role);
    const sig = approvals[role];
    ensure(
      typeof sig === 'string' && (await verifyMessage(keys[role], approveMessage({ network: plan[1], roundId: plan[2], role, planHash: hash }), sig)),
      'INVALID_APPROVAL',
      role,
    );
  }
  return hash;
}

export async function approvedMemo(plan: Plan, approvals: Approvals, keys: Record<Party, string>): Promise<string | null> {
  const hash = await verifyApprovals(plan, approvals, keys);
  return plan[4].length ? settlementMemo(hash) : null;
}

// What B copies from their own wallet for the incoming settlement payment.
export interface ReceivedFields {
  network: string;
  shielded: boolean;
  receiver: string;
  memo: string;
  units: string;
  txid: string;
  confirmations: number;
}

export async function receiptMismatches(
  plan: Plan,
  approvals: Approvals,
  keys: Record<Party, string>,
  txid: string,
  r: ReceivedFields,
): Promise<string[]> {
  const memo = await approvedMemo(plan, approvals, keys);
  ensure(memo !== null, 'NO_PAYMENT_PLAN');
  const settlement = plan[4] as ['A', 'B', string, string];
  const bad: string[] = [];
  if (r.network !== NETWORK) bad.push('network');
  if (r.shielded !== true) bad.push('shielded');
  if (r.receiver !== settlement[2]) bad.push('receiver');
  if (r.memo !== memo) bad.push('memo');
  if (r.units !== settlement[3]) bad.push('amount');
  if (!isHex64(txid) || r.txid !== txid) bad.push('txid');
  if (!Number.isSafeInteger(r.confirmations) || r.confirmations < 1) bad.push('confirmations');
  return bad;
}

// Matching fields is a manual check by B, not an independent chain verification.
export async function checkReceipt(...args: Parameters<typeof receiptMismatches>): Promise<'FIELDS_MATCH_ONLY'> {
  const bad = await receiptMismatches(...args);
  ensure(bad.length === 0, 'NEEDS_REVIEW', bad.join(','));
  return 'FIELDS_MATCH_ONLY';
}
