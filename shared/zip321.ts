// ZIP-321 payment request for a single recipient. The memo travels as base64url of
// its UTF-8 bytes without padding, as the spec requires.
import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from './encoding.js';
import { ensure } from './netting.js';

const MEMO_MAX_BYTES = 512;

export function formatUnits(units: string): string {
  ensure(/^(0|[1-9][0-9]*)$/.test(units), 'BAD_AMOUNT', units);
  const padded = units.padStart(9, '0');
  return `${padded.slice(0, -8)}.${padded.slice(-8)}`;
}

export function parseAmount(text: string): string {
  const m = /^([0-9]+)(?:\.([0-9]{1,8}))?$/.exec(text);
  ensure(m, 'BAD_AMOUNT', text);
  const units = BigInt(m![1]) * 100_000_000n + BigInt((m![2] ?? '').padEnd(8, '0'));
  return units.toString();
}

export function paymentUri(address: string, units: string, memoText: string): string {
  ensure(/^[a-z0-9]+$/.test(address), 'BAD_ADDRESS');
  const memo = utf8(memoText);
  ensure(memo.length <= MEMO_MAX_BYTES, 'MEMO_TOO_LONG');
  return `zcash:${address}?amount=${formatUnits(units)}&memo=${toBase64Url(memo)}`;
}

export function parsePaymentUri(uri: string): { address: string; units: string; memo: string } {
  const m = /^zcash:([a-z0-9]+)\?(.*)$/.exec(uri);
  ensure(m, 'BAD_URI');
  const params = new Map(m![2].split('&').map((kv) => kv.split('=', 2) as [string, string]));
  const amount = params.get('amount');
  const memo = params.get('memo');
  ensure(amount && memo !== undefined, 'BAD_URI');
  return { address: m![1], units: parseAmount(amount!), memo: fromUtf8(fromBase64Url(memo!)) };
}
