// Per-browser storage. Everything a company holds locally (signing key, invoices,
// wallet records) lives in this origin's IndexedDB and is never sent to the server.
import type { Invoice, Observation, Party } from '../../../shared/netting.js';
import { exportPublicKey, generateIdentity } from '../../../shared/protocol.js';

const DB = 'znetting';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export const get = <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key));
export const put = (key: string, value: unknown) => run<IDBValidKey>('readwrite', (s) => s.put(value, key));
export const keys = () => run<IDBValidKey[]>('readonly', (s) => s.getAllKeys());

export interface Membership {
  roundId: string;
  role: Party;
  invite: string;
}

export interface LocalRecord extends Observation {
  source: 'manual' | 'simulation';
}

export interface Local {
  membership: Membership;
  keyPair: CryptoKeyPair;
  publicKey: string;
  invoices: Invoice[];
  invoiceSource: 'built-in synthetic' | 'uploaded CSV' | 'business demo selection';
  records: LocalRecord[];
  issuedRequest: string | null; // ZIP-321 URI once shown to A; it cannot be recalled
  sentPosition?: { position: string; address: string; signature: string };
}

const slot = (roundId: string, role: Party) => `round:${roundId}:${role}`;

export async function loadLocal(roundId: string, role: Party): Promise<Local | undefined> {
  return get<Local>(slot(roundId, role));
}

export async function saveLocal(local: Local): Promise<void> {
  await put(slot(local.membership.roundId, local.membership.role), local);
}

// A new key pair per round: updating a key means starting a new round.
export async function createLocal(membership: Membership, invoices: Invoice[], source: Local['invoiceSource'] = 'built-in synthetic', records: LocalRecord[] = []): Promise<Local> {
  const keyPair = await generateIdentity();
  const local: Local = {
    membership, keyPair, publicKey: await exportPublicKey(keyPair.publicKey),
    invoices, invoiceSource: source, records, issuedRequest: null,
  };
  await saveLocal(local);
  return local;
}

// How many companies of this round share this browser's storage. More than one means
// the honest label is "Single-device demo".
export async function rolesInThisBrowser(roundId: string): Promise<Party[]> {
  const prefix = `round:${roundId}:`;
  return (await keys()).map(String).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length) as Party);
}
