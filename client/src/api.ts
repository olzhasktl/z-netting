import type { Party, Plan } from '../../shared/netting.js';
import type { ReceivedFields } from '../../shared/protocol.js';

export class ApiFailure extends Error {
  constructor(public code: string, message: string) { super(message); }
}

async function call<T>(method: string, path: string, body?: unknown, invite?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (invite) headers.authorization = `Bearer ${invite}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(data.error ?? `HTTP_${res.status}`, data.message ?? data.error ?? res.statusText);
  return data as T;
}

export type Status =
  | 'collecting' | 'review' | 'approved' | 'awaiting_recipient' | 'recipient_confirmed'
  | 'rejected' | 'needs_review' | 'closed_without_payment';

export interface RoundView {
  roundId: string;
  network: string;
  mode: 'simulation' | 'testnet';
  status: Status;
  reason: string | null;
  you: Party | null;
  bAddress: string;
  members: Record<Party, { joined: boolean; publicKey: string | null; fingerprint: string | null }>;
  positions: Record<Party, { submitted: boolean; position?: string; address?: string; signature?: string }>;
  plan: Plan | null;
  planHash: string | null;
  approvals: Partial<Record<Party, { decision: 'approve' | 'reject'; signature: string }>>;
  payment: { txid: string; recordedAt: string } | null;
  receipt: { fields: ReceivedFields; method: string; signature: string; mismatches: string[] } | null;
  createdAt: string;
}

export const STATUS_LABEL: Record<Status, string> = {
  collecting: 'Collecting',
  review: 'Review',
  approved: 'Approved',
  awaiting_recipient: 'Awaiting recipient',
  recipient_confirmed: 'Recipient confirmed',
  rejected: 'Rejected',
  needs_review: 'Needs review',
  closed_without_payment: 'Closed without payment',
};

export const api = {
  config: () => call<{ network: string; testnetAvailable: boolean; testnetBAddress: string | null }>('GET', '/config'),
  createRound: (mode: 'simulation' | 'testnet') =>
    call<{ roundId: string; network: string; mode: string; invites: Record<Party, string> }>('POST', '/rounds', { mode }),
  join: (id: string, invite: string, publicKey: string) => call<{ role: Party; fingerprint: string }>('POST', `/rounds/${id}/join`, { invite, publicKey }),
  round: (id: string, invite: string) => call<RoundView>('GET', `/rounds/${id}`, undefined, invite),
  coordinator: (id: string) => call<RoundView>('GET', `/rounds/${id}/coordinator`),
  position: (id: string, invite: string, body: { position: string; address: string; signature: string }) =>
    call<RoundView>('POST', `/rounds/${id}/positions`, body, invite),
  approval: (id: string, invite: string, body: { decision: 'approve' | 'reject'; planHash: string; signature: string }) =>
    call<RoundView>('POST', `/rounds/${id}/approvals`, body, invite),
  payment: (id: string, invite: string, txid: string) => call<RoundView>('POST', `/rounds/${id}/payment`, { txid }, invite),
  receipt: (id: string, invite: string, body: { fields: ReceivedFields; method: string; signature: string }) =>
    call<RoundView>('POST', `/rounds/${id}/receipt`, body, invite),
  exportRecord: (id: string, invite: string) => call<unknown>('GET', `/rounds/${id}/export`, undefined, invite),
};
