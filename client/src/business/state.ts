// Business demo state: three synthetic companies on one device. This shared demo context
// sees all three ledgers, which is why it is labelled and kept apart from participant
// profiles. It is stored only in this browser.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildOpportunity, findTriangles, matchClaims, normalizeRows, type BusinessRow, type Claim, type DiscoveryPayment, type Opportunity,
} from '../../../shared/discovery.js';
import type { Party } from '../../../shared/netting.js';
import { parseBusinessCsv } from '../ledger/businessImport';
import { ALMATY_RESPONSE, AS_OF, DIRECTORY } from './demoData';
import { SAMPLE_CSV, TOKENS } from './samples';

export type SettleMode = 'simulation' | 'testnet';

export interface Snapshot { rows: BusinessRow[]; file: string; source: 'sample' | 'import'; importedAt: string }

export interface StartedRound {
  oppId: string;
  inputsVersion: string;
  roundId: string;
  invites: Record<Party, string>; // kept only in this browser, never shown by default
  createdAt: string;
  status: string;
  applied: boolean;
  keys: string[]; // obligation keys of the selected documents
  positions: Record<string, string>;
  mode?: SettleMode; // missing in rounds stored before testnet support: simulation
  txid?: string; // settlement TXID from the verified record
}

export interface DemoState {
  version: 1;
  activeBin: string;
  snapshots: Record<string, Snapshot>;
  payments: Record<string, DiscoveryPayment[]>;
  walletChecked: Record<string, boolean>;
  almatyResponse: boolean;
  declined: string[];
  rounds: StartedRound[];
  settled: string[];
  mode?: SettleMode;
  wallets?: Record<string, string>; // BIN -> the company's own unified address, as typed in Settings
}

const KEY = 'znetting:business-demo:v1';

function sampleSnapshot(bin: string): Snapshot {
  const company = DIRECTORY.find((d) => d.bin === bin)!;
  const r = parseBusinessCsv(SAMPLE_CSV[bin].text, company, AS_OF);
  if (r.errors.length) throw new Error(`Sample for ${company.name} is invalid`);
  return { rows: r.rows, file: SAMPLE_CSV[bin].file, source: 'sample', importedAt: new Date().toISOString() };
}

// All three group members start with their sample ledgers so every page has data;
// emptyLedger leaves Astana Construction without one to show the import step.
export function initialState(emptyLedger = false): DemoState {
  const snapshots: Record<string, Snapshot> = { '000000000002': sampleSnapshot('000000000002'), '000000000003': sampleSnapshot('000000000003') };
  if (!emptyLedger) snapshots['000000000001'] = sampleSnapshot('000000000001');
  return {
    version: 1,
    activeBin: '000000000001',
    snapshots,
    payments: {},
    walletChecked: {},
    almatyResponse: true,
    declined: [],
    rounds: [],
    settled: [],
  };
}

function load(): DemoState {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as DemoState | null;
    if (s && s.version === 1) return s;
  } catch { /* fall through to a fresh demo */ }
  return initialState();
}

export function useDemoState() {
  const [state, setState] = useState<DemoState>(load);
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  const update = useCallback((fn: (s: DemoState) => DemoState) => setState((s) => fn(s)), []);

  const derived = useMemo(() => {
    const snapshots: Record<string, Claim[]> = Object.fromEntries(Object.entries(state.snapshots).map(([bin, s]) => [bin, normalizeRows(s.rows)]));
    if (state.almatyResponse) snapshots[ALMATY_RESPONSE.owner] = [ALMATY_RESPONSE];
    const obligations = matchClaims({ directory: DIRECTORY, snapshots, payments: state.payments, tokens: TOKENS, settled: state.settled });
    const opportunities: Opportunity[] = findTriangles(obligations).map((c) => buildOpportunity(c, DIRECTORY, TOKENS, state.walletChecked));
    return { obligations, opportunities };
  }, [state]);

  return { state, update, ...derived, reset: (emptyLedger = false) => setState(initialState(emptyLedger)) };
}

export { sampleSnapshot };
