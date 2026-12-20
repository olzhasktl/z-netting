import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ledgerTotals, type DiscoveryPayment, type Obligation, type ObligationStatus, type Opportunity } from '../../../shared/discovery.js';
import { isHex64 } from '../../../shared/encoding.js';
import { ADVANCE_MEMO_RE, NETWORK, PARTIES, type Party } from '../../../shared/netting.js';
import { verifyRecord, type SettlementRecord } from '../../../shared/record.js';
import { parseAmount } from '../../../shared/zip321.js';
import { api } from '../api';
import { AS_OF, companyName, DIRECTORY } from '../business/demoData';
import { SAMPLE_CSV, TOKENS } from '../business/samples';
import { startApprovals } from '../business/startRound';
import { useDemoState, type DemoState, type SettleMode, type StartedRound } from '../business/state';
import { SIMULATED_ADVANCE } from '../fixtures';
import { parseBusinessCsv, TEMPLATE_HEADER, type ImportResult } from '../ledger/businessImport';
import { Network, type EdgeSpec } from '../Network';
import { applyCompanyNames, ErrorLine, errText, Json, Logo, Panel, setUsdPerZec, taz, tazUsd, usd, usdPerZec, type Tone } from '../ui';

type Tab = 'overview' | 'obligations' | 'payments' | 'netting' | 'settings';
const TABS: [Tab, string, string][] = [
  ['overview', 'Dashboard', 'Balances and what needs your attention'],
  ['obligations', 'Documents', 'Open invoices from your accounting export, reconciled with counterparties'],
  ['payments', 'Payments', 'Earlier shielded payments, reconciled with your own wallet'],
  ['netting', 'Netting', 'Proposals and netting acts signed by all members'],
  ['settings', 'Settings', 'Wallets used for settlement'],
];

const STATUS_TEXT: Record<ObligationStatus, string> = {
  matched: 'Matched', disputed: 'Disputed', pending: 'Pending', not_connected: 'Not connected', excluded: 'Excluded', settled: 'Settled',
};
const STATUS_TONE: Record<ObligationStatus, string> = {
  matched: 'ok', disputed: 'bad', pending: 'warn', not_connected: '', excluded: 'bad', settled: 'ok',
};
const COMPANY_STATUS = { demo_company: 'Demo company', joined: 'Joined', invitation_pending: 'Invitation pending' } as const;
const EXPLORER_TX = 'https://testnet.zecblock.com/tx/';
const roleOf = (bin: string) => DIRECTORY.find((d) => d.bin === bin)?.role ?? null;

const ADVANCE: DiscoveryPayment = {
  txid: SIMULATED_ADVANCE.txid, units: SIMULATED_ADVANCE.units, memo: SIMULATED_ADVANCE.memo,
  confirmations: SIMULATED_ADVANCE.confirmations, shielded: true, network: SIMULATED_ADVANCE.network,
  recipientBin: '000000000002', source: 'simulation',
};

function download(name: string, text: string, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}

export function Workspace() {
  applyCompanyNames(true);
  const { state, update, obligations, opportunities, reset } = useDemoState();
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);
  const me = DIRECTORY.find((d) => d.bin === state.activeBin)!;
  const mine = obligations.filter((o) => o.sides.some((s) => s.owner === me.bin));
  const opp = opportunities.find((o) => o.companies.includes(me.bin) && !state.declined.includes(o.id)) ?? null;
  const settledRound = [...state.rounds].reverse().find((r) => r.applied && r.keys.some((k) => mine.some((o) => o.key === k)));
  usePollRounds(state, update);
  const [config, setConfig] = useState<{ testnetAvailable: boolean; testnetBAddress: string | null } | null>(null);
  useEffect(() => { api.config().then(setConfig).catch(() => setConfig({ testnetAvailable: false, testnetBAddress: null })); }, []);
  // Testnet whenever the server knows the recipient's address; Simulation only as a labelled
  // fallback for a copy of the project without wallets.
  const testnetAvailable = !!config?.testnetAvailable;
  const mode: SettleMode = testnetAvailable ? 'testnet' : 'simulation';
  const liveTestnet = state.rounds.some((r) => r.mode === 'testnet' && !r.applied && !['rejected', 'verification_failed'].includes(r.status));
  useEffect(() => {
    // Data recorded under the other mode never mixes in: payments, checks and acts start over.
    if (!config || (state.mode ?? 'simulation') === mode || liveTestnet) return;
    update((s) => ({ ...s, mode, payments: {}, walletChecked: {}, rounds: [], settled: [], declined: [] }));
  }, [config, mode, state.mode, liveTestnet, update]);

  const tone: Tone = mine.some((o) => o.status === 'disputed') && !opp ? 'coral' : opp?.executable || settledRound ? 'mint' : 'amber';
  const [showGraph, setShowGraph] = useState(false);
  const ctx = { state, update, me: me.bin, mine, opp, opportunities, setError, setTab, settledRound, mode, testnetAvailable, showGraph };
  const openActs = state.rounds.filter((r) => !r.applied && !['rejected', 'verification_failed'].includes(r.status)).length;
  const page = TABS.find(([t]) => t === tab)!;
  if (!config) return <div className="app" />;

  return (
    <div className={`app tone-${tone}`}>
      <aside className="sidebar">
        <a className="brand" href="#/"><Logo />Z-Netting</a>
        <nav className="nav">
          {TABS.map(([t, label]) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {label}{t === 'netting' && (opp?.executable || openActs > 0) && <span className="badge">{openActs || 1}</span>}
            </button>
          ))}
        </nav>
        <details className="demo-panel">
          <summary>Demo controls</summary>
          <p className="hint">One browser holds all three synthetic companies so a presenter can switch between them. In a real group each company sees only its own rows.</p>
          <label className="check-line"><input type="checkbox" checked={state.almatyResponse} onChange={(e) => update((s) => ({ ...s, almatyResponse: e.target.checked }))} />Almaty Steel answers on INV-04</label>
          <label className="check-line"><input type="checkbox" checked={showGraph} onChange={(e) => setShowGraph(e.target.checked)} />Show the whole cycle as a graph</label>
          <button className="small" onClick={() => { if (confirm_('Reset to the demo data? Payments, wallet checks and netting acts in this browser are cleared.')) reset(); }}>Reset demo data</button>
          <button className="danger small" onClick={() => { if (confirm_('Start with no ledger for Astana Construction, to show the import step?')) reset(true); }}>Start with empty ledger</button>
          <a className="advanced" href="#/walkthrough">Advanced / open existing round</a>
        </details>
      </aside>
      <div className="app-main">
        <header className="app-top">
          <label className="company-switch">
            <select value={state.activeBin} onChange={(e) => update((s) => ({ ...s, activeBin: e.target.value }))} aria-label="Company">
              {DIRECTORY.filter((d) => d.role).map((d) => <option key={d.bin} value={d.bin}>{d.name}</option>)}
            </select>
          </label>
          <div className="top-meta">
            <span>BIN {me.bin}</span>
            <span>Chief accountant</span>
            <span>As of 20.12.2026</span>
            <span className={mode === 'testnet' ? 'flag-net' : 'flag-sim'}>{mode === 'testnet' ? 'Zcash testnet' : 'Simulation: wallets not configured'}</span>
            <span title="TAZ is test ZEC with no market price. Dollar amounts use the reference rate from Settings.">TAZ = test ZEC, 1 ZEC ≈ {usd('100000000')}</span>
            <span className="flag-sim">Synthetic companies</span>
          </div>
        </header>
        <main className="app-content" key={me.bin + tab}>
          <div className="page-title"><h2>{page[1]}</h2><p>{page[2]}</p></div>
          {config && !testnetAvailable && <p className="hint warn">Wallets are not configured on this server, so netting acts run in Simulation and move no funds. See Settings.</p>}
          <ErrorLine error={error} />
          {tab === 'overview' && <Overview {...ctx} />}
          {tab === 'obligations' && <Obligations {...ctx} />}
          {tab === 'payments' && <div className="ws-narrow enter"><PaymentsPanel {...ctx} /></div>}
          {tab === 'netting' && <Netting {...ctx} />}
          {tab === 'settings' && <Settings {...ctx} bAddress={config?.testnetBAddress ?? null} />}
        </main>
      </div>
    </div>
  );
}

interface Ctx {
  state: DemoState;
  update: (fn: (s: DemoState) => DemoState) => void;
  me: string;
  mine: Obligation[];
  opp: Opportunity | null;
  opportunities: Opportunity[];
  setError: (e: string | null) => void;
  setTab: (t: Tab) => void;
  settledRound: StartedRound | undefined;
  mode: SettleMode;
  testnetAvailable: boolean;
  showGraph: boolean;
}

function Kpi({ label, units, note, tone }: { label: string; units: string; note: string; tone?: string }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className={`kpi-value ${tone ?? ''}`}>≈ {usd(units)}</div>
      <div className="kpi-taz">{taz(units)} TAZ</div>
      <div className="hint">{note}</div>
    </div>
  );
}

function Overview(ctx: Ctx) {
  const { state, me, mine, opp, setTab, settledRound } = ctx;
  const totals = ledgerTotals(me, mine);
  const hasLedger = !!state.snapshots[me];
  if (!hasLedger) {
    return (
      <div className="ws-grid enter">
        <Panel title="No ledger yet" right={<span className="warn">action needed</span>}>
          <p className="sub">Upload your open payables and receivables as of 20.12.2026.<span className="soft">KazBeton and TransLogistics have already uploaded their sample ledgers.</span></p>
          <div className="frame-actions">
            <button className="primary" onClick={() => setTab('obligations')}>Import ledger</button>
            <button onClick={() => setTab('obligations')}>Load sample for {companyName(me)}</button>
          </div>
        </Panel>
      </div>
    );
  }
  const offset = opp ? opp.offsetPerCompany : '0';
  const due = opp ? BigInt(opp.positions[me] ?? '0') : 0n;
  return (
    <div className="enter">
      <div className="kpis kpis-4">
        <Kpi label="Payables" units={totals.payables} note="Per your ledger, minus confirmed payments" />
        <Kpi label="Receivables" units={totals.receivables} note="Per your ledger" />
        <Kpi label="Can be offset" units={offset} tone={opp?.executable ? 'ok' : opp ? 'warn' : ''} note={opp ? (opp.executable ? 'Matched documents in one cycle' : 'Estimate, see the proposal') : 'No netting cycle yet'} />
        <Kpi label="To pay after netting" units={(due < 0n ? -due : 0n).toString()} note={opp ? 'For the documents in the proposal' : 'No proposal yet'} />
      </div>
      {opp && <Savings opp={opp} />}
      <div className="ws-grid">
        <div className="ws-col">
          {settledRound && !opp ? <SettledCard round={settledRound} me={me} /> : <OpportunityCard {...ctx} />}
        </div>
        <div className="ws-col">
          <ObligationTable rows={mine} me={me} compact />
        </div>
      </div>
    </div>
  );
}

// The group-level payoff of the proposal: what would move without netting versus with it.
function Savings({ opp }: { opp: Opportunity }) {
  const open = BigInt(opp.openTotal);
  if (open === 0n) return null;
  const before = opp.edges.filter((e) => BigInt(e.open) > 0n).length;
  const after = opp.transfers.length;
  const pct = ((Number(open - BigInt(opp.transferTotal)) / Number(open)) * 100).toFixed(2);
  const payments = (n: number) => `${n} ${n === 1 ? 'payment' : 'payments'}`;
  return (
    <section className="panel savings">
      <div><div className="label">Without netting</div><div className="savings-big">≈ {usd(opp.openTotal)}</div><div className="hint">{payments(before)} across the group, {taz(opp.openTotal)} TAZ</div></div>
      <div className="savings-arrow" aria-hidden="true" />
      <div><div className="label">With netting</div><div className="savings-big ok">≈ {usd(opp.transferTotal)}</div><div className="hint">{payments(after)}, {taz(opp.transferTotal)} TAZ</div></div>
      <div><div className="label">Less money moved</div><div className="savings-big ok">{pct}%</div><div className="hint">{opp.executable ? 'For the invoices in this proposal' : 'Estimate until every wallet is checked'}</div></div>
    </section>
  );
}

function myRemainder(opp: Opportunity, me: string) {
  const p = BigInt(opp.positions[me] ?? '0');
  if (p < 0n) return { units: (-p).toString(), label: 'left to pay', tone: 'warn' };
  if (p > 0n) return { units: p.toString(), label: 'to receive', tone: 'ok' };
  return { units: null, label: 'Nothing left to pay', tone: 'ok' };
}

function OpportunityCard({ opp, me, mine, state, update, setTab }: Ctx) {
  if (!opp) {
    const disputed = mine.filter((o) => o.status === 'disputed');
    return (
      <Panel title="Netting proposal" right={<span className="bad">none yet</span>}>
        <p className="sub">No cycle of matched documents includes {companyName(me)}.<span className="soft">{disputed.length ? `Blocked by ${disputed.map((o) => `${o.documentNo}: ${o.reason}`).join(' ')}` : 'Counterparties may still need to upload or confirm documents.'}</span></p>
      </Panel>
    );
  }
  const rest = myRemainder(opp, me);
  const round = [...state.rounds].reverse().find((r) => r.oppId === opp.id);
  return (
    <section className={`panel opp ${opp.executable ? 'opp-ready' : ''}`}>
      <div className="panel-head"><span>Netting proposal</span><span className={opp.executable ? 'ok' : 'warn'}>{opp.executable ? 'ready to sign' : 'estimate only'}</span></div>
      <div className="opp-figures">
        <div><div className="opp-big ok">{taz(opp.offsetPerCompany)} TAZ</div><div className="label">can be offset, ≈ {usd(opp.offsetPerCompany)}</div></div>
        <div><div className={`opp-big ${rest.tone}`}>{rest.units ? `${taz(rest.units)} TAZ` : rest.label}</div><div className="label">{rest.units ? `${rest.label}, ≈ ${usd(rest.units)}` : ''}</div></div>
      </div>
      <p className="sub">Offset {tazUsd(opp.offsetPerCompany)} of your payables. {opp.transfers.length ? `One transfer of ${tazUsd(opp.transferTotal)} remains for these three invoices.` : 'No transfer remains for these three invoices.'}</p>
      <ul className="local-list">
        {opp.edges.filter((e) => e.obligation.debtor === me || e.obligation.creditor === me).map((e) => (
          <li key={e.obligation.key}><span>{e.obligation.documentNo} {e.obligation.debtor === me ? `to ${companyName(e.obligation.creditor)}` : `from ${companyName(e.obligation.debtor)}`}</span><span className="num">{taz(e.open)}</span></li>
        ))}
        {mine.filter((o) => !opp.edges.some((e) => e.obligation.key === o.key)).map((o) => (
          <li key={o.key} className="excluded"><span>{o.documentNo} excluded</span><span className="muted-note">{o.reason}</span></li>
        ))}
      </ul>
      {opp.blockers.map((b) => <p key={b} className="hint warn">{b}</p>)}
      {round && <p className="hint">Netting act {round.roundId.slice(0, 8)}: {actStatus(round)}</p>}
      <div className="frame-actions">
        <button className="primary" onClick={() => setTab('netting')}>Review proposal</button>
        {opp.blockers.some((b) => b.startsWith('Estimate only')) && <button onClick={() => setTab('payments')}>Reconcile payments</button>}
        <button className="ghost" onClick={() => update((s) => ({ ...s, declined: [...s.declined, opp.id] }))}>Decline</button>
      </div>
    </section>
  );
}

function SettledCard({ round, me }: { round: StartedRound; me: string }) {
  const myAbs = (BigInt(round.positions[me] ?? '0') < 0n ? -BigInt(round.positions[me]) : BigInt(round.positions[me] ?? '0')).toString();
  return (
    <section className="panel opp opp-ready">
      <div className="panel-head"><span>Netting act {round.roundId.slice(0, 8)} / {round.mode === 'testnet' ? 'testnet settlement' : 'simulated settlement'}</span><span className="ok">closed</span></div>
      <div className="opp-figures">
        <div><div className="opp-big ok">{round.keys.length} documents</div><div className="label">closed by the signed plan</div></div>
        <div><div className="opp-big">{taz(myAbs)} TAZ</div><div className="label">{BigInt(round.positions[me] ?? '0') < 0n ? 'paid in one transfer' : BigInt(round.positions[me] ?? '0') > 0n ? 'received' : 'no transfer'}, ≈ {usd(myAbs)}</div></div>
      </div>
      {round.mode === 'testnet'
        ? <p className="sub">One shielded testnet payment, confirmed by the recipient.<span className="soft">{companyName(DIRECTORY.find((d) => d.role === 'B')!.bin)} matched it in its own wallet and signed the receipt; this app does not verify the chain itself. Other documents stay open and nothing was posted to 1C.</span></p>
        : <p className="sub">Simulated settlement: no funds moved.<span className="soft">Other documents stay open. Nothing was posted to 1C and no debt is legally discharged by this app.</span></p>}
      {round.txid && round.mode === 'testnet' && <p className="hint mono">TXID <a href={EXPLORER_TX + round.txid} target="_blank" rel="noreferrer">{round.txid}</a></p>}
    </section>
  );
}

function PaymentsPanel({ state, update, me, mine, setError, mode }: Ctx) {
  const [confirmNotInExport, setConfirm] = useState(false);
  // Documents with a group member that carry an agreed payment token: the memo is known
  // from the ledger, so the accountant only copies the TXID and confirmations from the wallet.
  const linkable = mine.filter((o) => TOKENS[o.documentNo] && !!roleOf(o.debtor === me ? o.creditor : o.debtor) && o.status !== 'settled');
  const defaultAmount = (docNo: string) => (docNo === 'INV-01' ? taz(SIMULATED_ADVANCE.units) : '');
  const firstDoc = linkable[0]?.documentNo ?? '';
  const [f, setF] = useState({ doc: firstDoc, txid: '', amount: defaultAmount(firstDoc), confirmations: '1' });
  const records = state.payments[me] ?? [];
  const relevant = mine.some((o) => o.documentNo === 'INV-01');
  const applied = records.some((r) => r.txid === ADVANCE.txid);
  const apply = () => {
    if (!confirmNotInExport) return setError('Confirm that this payment is not already reflected in your export.');
    setError(null);
    update((s) => ({ ...s, payments: { ...s.payments, [me]: [...(s.payments[me] ?? []).filter((r) => r.txid !== ADVANCE.txid), ADVANCE] } }));
  };
  // A real payment as this company's own wallet shows it. The recipient comes from the
  // document the memo token belongs to, never from the amount or a fixed role.
  const record = () => {
    const txid = f.txid.trim().toLowerCase();
    const memo = TOKENS[f.doc] ? `ZN2:P:${TOKENS[f.doc]}` : '';
    const token = ADVANCE_MEMO_RE.exec(memo)?.[1];
    const doc = token ? mine.find((o) => TOKENS[o.documentNo] === token) : undefined;
    const confirmations = Number(f.confirmations);
    let units = '';
    try { units = parseAmount(f.amount.trim()); } catch { /* reported below */ }
    const problem = !isHex64(txid) ? 'TXID must be 64 hex characters, as the wallet shows it.'
      : !units || units === '0' ? 'Amount must be in TAZ, for example 0.004.'
      : !token || !doc ? 'Choose the document this payment belongs to.'
      : !Number.isSafeInteger(confirmations) || confirmations < 1 ? 'Wait for at least 1 confirmation in the wallet.'
      : !confirmNotInExport ? 'Confirm that this payment is not already reflected in your export.'
      : records.some((r) => r.txid === txid && (r.units !== units || r.memo !== memo)) ? 'This TXID is already recorded with different values. Check the wallet.'
      : null;
    if (problem) return setError(problem);
    setError(null);
    const rec: DiscoveryPayment = { txid, units, memo, confirmations, shielded: true, network: NETWORK, recipientBin: doc!.creditor, source: 'manual' };
    update((s) => ({ ...s, payments: { ...s.payments, [me]: [...(s.payments[me] ?? []).filter((r) => r.txid !== txid), rec] } }));
    setF({ ...f, txid: '', confirmations: '1' });
  };
  const remove = (txid: string) => update((s) => ({ ...s, payments: { ...s.payments, [me]: (s.payments[me] ?? []).filter((r) => r.txid !== txid) } }));
  const checked = !!state.walletChecked[me];
  return (
    <Panel title="Wallet reconciliation" right={checked ? <span className="ok">payments checked</span> : <span className="warn">not checked</span>}>
      {mode === 'simulation' && relevant && !applied && (
        <div className="pay-line">
          <span className="num">{me === ADVANCE.recipientBin ? '+' : '-'}{taz(ADVANCE.units)} TAZ <span className="usd">≈ {usd(ADVANCE.units)}</span></span>
          <span className="memo small">{ADVANCE.memo}</span>
          <span className="pill warn">in wallet, not in ledger</span>
        </div>
      )}
      {records.length === 0 && !(mode === 'simulation' && relevant && !applied) && <p className="hint">No earlier shielded payments recorded.</p>}
      {records.map((r) => (
        <div key={r.txid} className="pay-line">
          <span className="num">{me === r.recipientBin ? '+' : '-'}{taz(r.units)} TAZ <span className="usd">≈ {usd(r.units)}</span></span>
          <span className="memo small">{r.memo}</span>
          <span className={`pill ${r.source === 'simulation' ? 'warn' : ''}`}>{r.source === 'manual' ? `wallet / ${r.confirmations} conf` : r.source}</span>
          <button className="small ghost" onClick={() => remove(r.txid)}>Remove</button>
        </div>
      ))}
      {mode === 'testnet' && linkable.length > 0 && (
        <table className="compare">
          <thead><tr><th>Document</th><th>Counterparty</th><th>Memo in the wallet</th><th>In this workspace</th></tr></thead>
          <tbody>
            {linkable.map((o) => {
              const memo = `ZN2:P:${TOKENS[o.documentNo]}`;
              const rec = records.find((r) => r.memo === memo);
              return (
                <tr key={o.key}>
                  <td>{o.documentNo}</td>
                  <td>{companyName(o.debtor === me ? o.creditor : o.debtor)}</td>
                  <td className="mono small">{memo}</td>
                  <td>{rec ? <span className="pill ok">recorded</span> : <span className="pill warn">check wallet</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {mode === 'testnet' && (
        <>
          <p className="hint">If {companyName(me)}'s wallet shows a payment with one of these memos, record it here. Copy the TXID and confirmations from the wallet; the memo comes from the document.</p>
          <label className="field">Document
            <select value={f.doc} onChange={(e) => setF({ ...f, doc: e.target.value, amount: defaultAmount(e.target.value) })}>
              {linkable.map((o) => <option key={o.key} value={o.documentNo}>{o.documentNo} / {companyName(o.debtor === me ? o.creditor : o.debtor)}</option>)}
            </select>
          </label>
          <label className="field">TXID<input value={f.txid} onChange={(e) => setF({ ...f, txid: e.target.value })} placeholder="64 hex characters, from the wallet" /></label>
          <label className="field">Amount, TAZ<input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.004" /></label>
          <label className="field">Confirmations<input value={f.confirmations} onChange={(e) => setF({ ...f, confirmations: e.target.value })} inputMode="numeric" /></label>
          <label className="check-line"><input type="checkbox" checked={confirmNotInExport} onChange={(e) => setConfirm(e.target.checked)} />This payment is not reflected in the ledger I imported</label>
          <div className="frame-actions"><button onClick={record}>Record wallet payment</button></div>
        </>
      )}
      {mode === 'simulation' && relevant && !applied && (
        <>
          <label className="check-line"><input type="checkbox" checked={confirmNotInExport} onChange={(e) => setConfirm(e.target.checked)} />This payment is not reflected in the ledger I imported</label>
          <div className="frame-actions"><button onClick={apply}>Apply simulated 0.004 advance (INV-01)</button></div>
        </>
      )}
      <div className="frame-actions">
        <button onClick={() => update((s) => ({ ...s, walletChecked: { ...s.walletChecked, [me]: !checked } }))}>{checked ? 'Undo wallet check' : 'Mark wallet checked'}</button>
      </div>
      <p className="hint">Payments link to a document only through its agreed memo token, never by amount. Applying the same TXID twice changes nothing.</p>
    </Panel>
  );
}

function ObligationTable({ rows, me, compact, filter }: { rows: Obligation[]; me: string; compact?: boolean; filter?: { cp: string; status: string } }) {
  const shown = rows.filter((o) => {
    const cp = o.debtor === me ? o.creditor : o.debtor;
    return (!filter?.cp || filter.cp === cp) && (!filter?.status || filter.status === o.status);
  });
  return (
    <Panel title="Documents / per your ledger" right={`${shown.length} rows`}>
      <table className="compare docs">
        <thead><tr><th>Document</th><th>Counterparty</th>{!compact && <th className="num">Original, TAZ</th>}<th className="num">Open, TAZ</th><th>Status</th></tr></thead>
        <tbody>
          {shown.map((o) => {
            const side = o.sides.find((s) => s.owner === me)!;
            const cp = o.debtor === me ? o.creditor : o.debtor;
            const sign = o.debtor === me ? '-' : '+';
            return (
              <tr key={o.key}>
                <td><div>{o.documentNo}</div><div className="hint mono">{o.documentDate}</div></td>
                <td><div>{companyName(cp)}</div><div className="hint">{o.debtor === me ? 'We owe' : 'Owed to us'}</div></td>
                {!compact && <td className="num">{sign}{taz(side.units)}</td>}
                <td className="num">{o.status === 'settled' || side.open === '0' ? taz('0') : `${sign}${taz(side.open)}`}<div className="hint">≈ {o.status === 'settled' ? usd('0') : usd(side.open)}</div></td>
                <td>
                  <span className={`pill ${STATUS_TONE[o.status]}`}>{STATUS_TEXT[o.status]}</span>
                  <div className="hint reason">{o.reason}{o.sides.some((s) => s.synthetic) ? ' (Synthetic counterpart response)' : ''}</div>
                  {o.status === 'not_connected' && <InviteText cp={cp} me={me} />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

function InviteText({ cp, me }: { cp: string; me: string }) {
  const [done, setDone] = useState(false);
  const text = `${companyName(me)} invites ${companyName(cp)} to compare open invoices as of 20.12.2026 in Z-Netting. Nothing is sent automatically.`;
  return <button className="small" onClick={() => navigator.clipboard.writeText(text).then(() => setDone(true))}>{done ? 'Copied' : 'Copy invitation text'}</button>;
}

function Obligations(ctx: Ctx) {
  const { state, update, me, mine, setError } = ctx;
  const company = DIRECTORY.find((d) => d.bin === me)!;
  const [preview, setPreview] = useState<{ file: string; source: 'sample' | 'import'; result: ImportResult } | null>(null);
  const [filter, setFilter] = useState({ cp: '', status: '' });
  const current = state.snapshots[me];

  const read = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) return setError('Only CSV files are supported in this version.');
    setPreview({ file: file.name, source: 'import', result: parseBusinessCsv(await file.text(), company, AS_OF) });
  };
  const sample = () => setPreview({ file: SAMPLE_CSV[me].file, source: 'sample', result: parseBusinessCsv(SAMPLE_CSV[me].text, company, AS_OF) });
  const confirm = () => {
    if (!preview || preview.result.errors.length) return;
    const same = current && JSON.stringify(current.rows) === JSON.stringify(preview.result.rows);
    update((s) => ({
      ...s,
      snapshots: { ...s.snapshots, [me]: { rows: preview.result.rows, file: preview.file, source: preview.source, importedAt: new Date().toISOString() } },
      // New inputs need a fresh wallet check; re-importing the same file changes nothing.
      walletChecked: same ? s.walletChecked : { ...s.walletChecked, [me]: false },
    }));
    setPreview(null);
    setError(null);
  };
  const counterparties = mine.map((o) => (o.debtor === me ? o.creditor : o.debtor)).filter((v, i, a) => a.indexOf(v) === i);
  const others = Object.entries(state.snapshots).filter(([bin, s]) => bin !== me && s.source === 'sample');

  return (
    <div className="ws-col enter">
      <div className="ws-col">
        <Panel title="Import from accounting" right={current ? `${current.file} / ${current.source}` : 'nothing imported'}>
          <div className="frame-actions">
            <label className="button primary-outline">Import CSV export<input type="file" accept=".csv,text/csv" hidden onChange={(e) => { read(e.target.files?.[0]); e.target.value = ''; }} /></label>
            <button onClick={sample}>Load sample for {company.name}</button>
            <button className="ghost" onClick={() => download('z-netting-ledger-template.csv', `${TEMPLATE_HEADER}\n${company.bin},${AS_OF},000000000002,KazBeton,INV-01,2026-12-08,payable,0.100,TAZ\n`)}>Download template</button>
          </div>
          {others.length > 0 && <p className="hint">{others.map(([bin]) => companyName(bin)).join(' and ')} use sample data. Your import does not change theirs.</p>}
          <p className="hint">Open balances as of 20.12.2026, before any payment you will apply separately. Template columns: <span className="mono wrap-any">{TEMPLATE_HEADER.split(',').join(', ')}</span>.</p>
        </Panel>
        {preview && <ImportPreview preview={preview} company={company.bin} onConfirm={confirm} onCancel={() => setPreview(null)} />}
        {current && <div className="frame-actions"><button className="ghost small" onClick={() => update((s) => { const { [me]: _, ...rest } = s.snapshots; return { ...s, snapshots: rest }; })}>Remove imported ledger</button></div>}
      </div>
      <div className="ws-col">
        <div className="filters">
          <select value={filter.cp} onChange={(e) => setFilter({ ...filter, cp: e.target.value })}>
            <option value="">All counterparties</option>
            {counterparties.map((c) => <option key={c} value={c}>{companyName(c)}</option>)}
          </select>
          <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <ObligationTable rows={mine} me={me} filter={filter} />
      </div>
    </div>
  );
}

const confirm_ = (q: string) => window.confirm(q);

function ImportPreview({ preview, company, onConfirm, onCancel }: { preview: { file: string; result: ImportResult }; company: string; onConfirm: () => void; onCancel: () => void }) {
  const { result } = preview;
  const pay = result.rows.filter((r) => r.direction === 'payable').reduce((s, r) => s + BigInt(r.units), 0n);
  const rec = result.rows.filter((r) => r.direction === 'receivable').reduce((s, r) => s + BigInt(r.units), 0n);
  const cps = result.rows.map((r) => r.counterpartyBin).filter((v, i, a) => a.indexOf(v) === i);
  return (
    <Panel title={`Preview / ${preview.file}`} right={result.errors.length ? <span className="bad">{result.errors.length} errors</span> : <span className="ok">{result.rows.length} rows valid</span>}>
      {result.errors.length > 0 ? (
        <ul className="local-list">{result.errors.map((e, i) => <li key={i}><span className="bad">Line {e.line}</span><span>{e.message}</span></li>)}</ul>
      ) : (
        <>
          <table className="compare">
            <thead><tr><th>Line</th><th>Document</th><th>Counterparty</th><th>Direction</th><th>Amount</th></tr></thead>
            <tbody>{result.rows.map((r) => <tr key={r.line}><td>{r.line}</td><td>{r.documentNo}</td><td>{r.counterpartyName} <span className="hint mono">{r.counterpartyBin}</span></td><td>{r.direction}</td><td className="num">{taz(r.units)}</td></tr>)}</tbody>
          </table>
          <dl className="kv preview-kv">
            <dt>Columns</dt><dd>{Object.values(result.columns).join(', ')} ({result.delimiter === ';' ? 'semicolon' : 'comma'})</dd>
            <dt>Counterparties</dt><dd>{cps.map((c) => `${companyName(c)} (${COMPANY_STATUS[DIRECTORY.find((d) => d.bin === c)?.status ?? 'invitation_pending']})`).join(', ')}</dd>
            <dt>To pay</dt><dd className="num left">{tazUsd(pay.toString())}</dd>
            <dt>To receive</dt><dd className="num left">{tazUsd(rec.toString())}</dd>
          </dl>
        </>
      )}
      <div className="frame-actions">
        <button className="primary" disabled={result.errors.length > 0} onClick={onConfirm}>Confirm import</button>
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
      <p className="hint">Nothing changes until you confirm. Confirming replaces the snapshot of {companyName(company)} for 20.12.2026; an error never erases the previous one.</p>
    </Panel>
  );
}

// Explains why there is no proposal for this company and offers the one action that fixes it.
function NoProposal({ state, update, me, mine, opportunities, setTab }: Ctx) {
  const declined = opportunities.filter((o) => o.companies.includes(me) && state.declined.includes(o.id));
  // Only documents with group members can block a netting cycle; Almaty Steel and City Development are outside it.
  const inGroup = (o: Obligation) => !!roleOf(o.debtor === me ? o.creditor : o.debtor);
  const disputed = mine.filter((o) => o.status === 'disputed' && inGroup(o));
  const waiting = mine.filter((o) => o.status === 'pending' && inGroup(o));
  const closed = mine.some((o) => o.status === 'settled');
  const items: [string, ReactNode][] = [];
  if (!state.snapshots[me]) items.push([`${companyName(me)} has not imported its documents yet.`, <button className="primary" onClick={() => setTab('obligations')}>Import documents</button>]);
  if (declined.length) items.push(['You declined the netting proposal for this cycle.', <button onClick={() => update((s) => ({ ...s, declined: s.declined.filter((id) => !declined.some((o) => o.id === id)) }))}>Restore proposal</button>]);
  for (const o of disputed) {
    const payment = /Earlier payment/.test(o.reason);
    items.push([`${o.documentNo}: ${o.reason}`, payment ? <button onClick={() => setTab('payments')}>Reconcile payments</button> : <button onClick={() => setTab('obligations')}>Open documents</button>]);
  }
  for (const o of waiting) items.push([`${o.documentNo}: ${o.reason}`, null]);
  if (closed && !items.length) items.push(['The documents of the last cycle are closed by a signed netting act. Nothing else can be offset right now.', null]);
  if (!items.length) items.push(['No cycle of matched documents includes this company yet. Counterparties may still need to upload or confirm documents.', null]);
  return (
    <div className="enter ws-narrow">
      <Panel title="No netting proposal yet" right={<span className="warn">what is missing</span>}>
        <ol className="checklist">
          {items.map(([what, action], i) => (
            <li key={i} className="next"><span className="tick">{i + 1}</span><span className="what">{what}</span>{action && <span className="frame-actions">{action}</span>}</li>
          ))}
        </ol>
        <p className="hint">A proposal appears when three companies' matched documents form a cycle and every earlier payment is recorded on both sides.</p>
      </Panel>
    </div>
  );
}

function Opportunities(ctxAll: Ctx) {
  const { opp, me, state, update, setError, setTab, mode, testnetAvailable, showGraph } = ctxAll;
  const network = showGraph;
  const [after, setAfter] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!opp) return <NoProposal {...ctxAll} />;
  const edgesMine = opp.edges.filter((e) => e.obligation.debtor === me || e.obligation.creditor === me);
  const hidden = opp.edges.length - edgesMine.length;
  const shown = network ? opp.edges : edgesMine;
  const graph: EdgeSpec[] = opp.edges.map((e) => {
    const from = roleOf(e.obligation.debtor)!, to = roleOf(e.obligation.creditor)!;
    const remaining = BigInt(e.remaining) > 0n;
    return {
      from, to, tag: after ? (remaining ? taz(e.remaining) : taz(e.offset)) : taz(e.open),
      detail: `${e.obligation.documentNo}: ${companyName(e.obligation.debtor)} owes ${companyName(e.obligation.creditor)} ${taz(e.open)} TAZ open; ${taz(e.offset)} offset`,
      state: after && !remaining ? 'faded' : 'live',
    };
  });
  const coordinatorSees = Object.fromEntries(PARTIES.map((p) => [p, { position: opp.positions[opp.companies.find((c) => roleOf(c) === p)!] ?? '0', address: p === 'B' ? '<B settlement address>' : '', signature: '<signed by the company>' }]));
  const start = async () => {
    setBusy(true);
    try {
      const round = await startApprovals(opp, state.payments, mode);
      update((s) => ({ ...s, rounds: [...s.rounds, round] }));
      setTab('netting');
      setError(null);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const active = state.rounds.find((r) => r.oppId === opp.id && r.inputsVersion === opp.inputsVersion && !['rejected'].includes(r.status));
  return (
    <div className="ws-grid enter">
      <div className="ws-col">
        <Panel title="Netting proposal / documents in the cycle" right={network ? 'whole cycle (demo)' : `${companyName(me)} documents`}>
          <table className="compare">
            <thead><tr><th>Document</th><th>Original, TAZ</th><th>Paid earlier</th><th>Offset</th><th>Remaining</th></tr></thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.obligation.key}>
                  <td>{e.obligation.documentNo}<div className="hint">{companyName(e.obligation.debtor)} to {companyName(e.obligation.creditor)}</div></td>
                  <td className="num">{taz(e.original)}</td><td className="num">{taz(e.applied)}</td><td className="num ok">{taz(e.offset)}</td><td className="num">{taz(e.remaining)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!network && hidden > 0 && <p className="hint">{hidden} more document between other members is part of the cycle and hidden from {companyName(me)}.</p>}
          <dl className="kv preview-kv">
            <dt>Cycle total</dt><dd>{tazUsd(opp.originalTotal)} in three invoices, {taz(opp.paidTotal)} paid earlier, {taz(opp.openTotal)} open</dd>
            <dt>Offset</dt><dd>{tazUsd(opp.offsetPerCompany)} per company, {tazUsd(opp.nettedTotal)} across the cycle</dd>
            <dt>Transfer</dt><dd>{opp.transfers.length ? opp.transfers.map((t) => `${companyName(t.from)} pays ${companyName(t.to)} ${tazUsd(t.units)}`).join('; ') : 'none'}</dd>
            {BigInt(opp.openTotal) > 0n && <><dt>Volume</dt><dd>Transfers down {((Number(BigInt(opp.openTotal) - BigInt(opp.transferTotal)) / Number(opp.openTotal)) * 100).toFixed(2)}% for the open obligations of this cycle only. Fees not included.</dd></>}
          </dl>
          {opp.blockers.map((b) => <p key={b} className="hint warn">{b}</p>)}
          <div className="frame-actions">
            <button className="primary" disabled={!opp.executable || busy || !!active || (mode === 'testnet' && !testnetAvailable)} onClick={start}>{active ? 'Already sent for signature' : busy ? 'Sending...' : 'Send for signature'}</button>
          </div>
          {!active && opp.companies.some((c) => !state.walletChecked[c]) && (
            <div className="next-step">
              <p><strong>Why the button is off:</strong> before signing, each company checks its own wallet for earlier payments, so no invoice is paid twice. Checked: {opp.companies.filter((c) => state.walletChecked[c]).length} of 3. Still to check: {opp.companies.filter((c) => !state.walletChecked[c]).map(companyName).join(', ')}. Switch company at the top to check the others.</p>
              <button onClick={() => setTab('payments')}>Check wallet on Payments</button>
            </div>
          )}
          {mode === 'testnet'
            ? <p className="hint">Sending for signature opens a testnet netting act with three app keys in this browser. {companyName(DIRECTORY.find((d) => d.role === 'A')!.bin)} pays the remainder from its own wallet; this app never holds funds or keys.</p>
            : <p className="hint">Sending for signature opens a simulated netting act with three app keys in this browser. Reviewing never moves funds.</p>}
        </Panel>
      </div>
      <div className="ws-col">
        {network && (
          <Panel title="Sample network / demo only" right={<span className="tabs inline"><button className={!after ? 'active' : ''} onClick={() => setAfter(false)}>Before</button><button className={after ? 'active' : ''} onClick={() => setAfter(true)}>After</button></span>}>
            <Network edges={graph} caption={after ? 'Faded edges are cleared by the offset' : 'Open balances after the earlier payment'} />
          </Panel>
        )}
        <Panel title="Privacy / what leaves this company" right={<span className="ok">net balances only</span>}>
          <p className="sub compact-sub">The coordinator receives three signed net balances and nothing else.<span className="soft">No BIN, document number, ledger row or earlier payment is sent.</span></p>
          <details className="raw"><summary>Show the exact payload</summary><Json value={coordinatorSees} /></details>
        </Panel>
      </div>
    </div>
  );
}

// Polls rounds started here and applies a confirmed settlement once, after checking the
// signed export against this round, its mode and the positions the workspace proposed.
function usePollRounds(state: DemoState, update: Ctx['update']) {
  const live = useMemo(() => state.rounds.filter((r) => !r.applied && !['rejected', 'verification_failed'].includes(r.status)), [state.rounds]);
  useEffect(() => {
    if (!live.length) return;
    let stop = false;
    const tick = async () => {
      for (const r of live) {
        try {
          const v = await api.coordinator(r.roundId);
          let status: string = v.status;
          let applied = false;
          let txid: string | undefined;
          if (v.status === 'recipient_confirmed' || v.status === 'closed_without_payment') {
            const rec = (await api.exportRecord(r.roundId, r.invites.A)) as SettlementRecord;
            const check = await verifyRecord(rec);
            const positionsMatch = rec.plan[3].every(([role, , pos]) => pos === r.positions[DIRECTORY.find((d) => d.role === role)!.bin]);
            if (check.ok && rec.roundId === r.roundId && rec.mode === (r.mode ?? 'simulation') && positionsMatch) { applied = true; txid = rec.payment?.txid; }
            else status = 'verification_failed';
          }
          if (stop) return;
          if (status !== r.status || applied) {
            update((s) => ({
              ...s,
              rounds: s.rounds.map((x) => (x.roundId === r.roundId ? { ...x, status, applied: x.applied || applied, txid: x.txid ?? txid } : x)),
              settled: applied && !s.rounds.find((x) => x.roundId === r.roundId)?.applied ? [...new Set([...s.settled, ...r.keys])] : s.settled,
            }));
          }
        } catch { /* keep polling */ }
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [live, update]);
}

function actStatus(r: StartedRound): string {
  if (r.applied) return 'Closed';
  if (r.status === 'verification_failed') return 'Signed record did not verify';
  const labels: Record<string, string> = {
    collecting: 'Waiting for balance signatures', review: 'Waiting for approvals of the act', approved: 'Waiting for payment',
    awaiting_recipient: 'Waiting for the recipient to confirm', needs_review: 'Receipt needs review', rejected: 'Rejected',
    recipient_confirmed: 'Verifying the signed record', closed_without_payment: 'Verifying the signed record',
  };
  return labels[r.status] ?? r.status;
}

function Netting(ctx: Ctx) {
  const { opp, state } = ctx;
  const active = opp ? state.rounds.find((r) => r.oppId === opp.id && r.inputsVersion === opp.inputsVersion && r.status !== 'rejected') : undefined;
  return (
    <div className="ws-col">
      {state.rounds.length > 0 && <Settlements {...ctx} />}
      {(!state.rounds.length || (opp && !active)) && <Opportunities {...ctx} />}
    </div>
  );
}

// A netting act as a checklist: each company sees which step is open and who acts next.
// The links open the existing signing pages, one browser profile per company.
function Settlements({ state, setError, opportunities }: Ctx) {
  const exportRecord = async (r: StartedRound) => {
    try { download(`z-netting-${r.roundId}.json`, JSON.stringify(await api.exportRecord(r.roundId, r.invites.A), null, 2), 'application/json'); }
    catch (e) { setError(errText(e)); }
  };
  const binOf = (p: Party) => DIRECTORY.find((d) => d.role === p)!.bin;
  return (
    <div className="ws-col enter">
      {[...state.rounds].reverse().map((r) => {
        const done = r.applied;
        const current = opportunities.find((o) => o.id === r.oppId);
        const stale = !done && (!current || current.inputsVersion !== r.inputsVersion);
        const issued = ['approved', 'awaiting_recipient', 'needs_review'].includes(r.status);
        const payer = Object.entries(r.positions).find(([, v]) => BigInt(v) < 0n);
        const payee = Object.entries(r.positions).find(([, v]) => BigInt(v) > 0n);
        const amount = payer ? tazUsd((-BigInt(payer[1])).toString()) : '0.000 TAZ';
        const st = r.status;
        const stepsDone = [
          st !== 'collecting',
          ['approved', 'awaiting_recipient', 'needs_review', 'recipient_confirmed', 'closed_without_payment'].includes(st),
          ['awaiting_recipient', 'needs_review', 'recipient_confirmed'].includes(st) || st === 'closed_without_payment',
          done,
        ];
        const link = (p: Party, label: string) => <a key={p} className="button small" href={`#/round/${r.roundId}/${p}`} target="_blank" rel="noreferrer">{label}</a>;
        const steps: [string, ReactNode][] = [
          ['Net balances signed by all three companies', PARTIES.map((p) => link(p, `Sign as ${companyName(binOf(p))}`))],
          ['Netting act approved by all three companies', PARTIES.map((p) => link(p, `Approve as ${companyName(binOf(p))}`))],
          [payer && payee ? `${companyName(payer[0])} pays ${companyName(payee[0])} ${amount}${state.wallets?.[payer[0]] ? ` from ${state.wallets[payer[0]].slice(0, 12)}...` : ''}` : 'No transfer needed', payer ? link('A', `Pay as ${companyName(payer[0])}`) : null],
          [payee ? `${companyName(payee[0])} confirms receipt; documents close` : 'Documents close', payee ? link('B', `Confirm as ${companyName(payee[0])}`) : null],
        ];
        const next = stepsDone.indexOf(false);
        return (
          <Panel key={r.roundId} title={`Netting act ${r.roundId.slice(0, 8)} / ${r.keys.map((k) => k.split('#')[1]).join(', ')}`}
            right={<span className={done ? 'ok' : st === 'verification_failed' || st === 'rejected' ? 'bad' : 'warn'}>{actStatus(r)}{r.mode === 'testnet' ? ' / testnet' : ' / simulation'}</span>}>
            <ol className="checklist">
              {steps.map(([label, action], i) => (
                <li key={label} className={stepsDone[i] ? 'done' : i === next ? 'next' : ''}>
                  <span className="tick">{stepsDone[i] ? 'Done' : i === next ? 'Next' : ''}</span>
                  <span className="what">{label}</span>
                  {i === next && !done && (!stale || issued) && st !== 'rejected' && st !== 'verification_failed' && <span className="frame-actions">{action}</span>}
                </li>
              ))}
            </ol>
            {stale && <p className="error">{issued ? 'Paused: inputs changed after the payment request was issued. Check the earlier transfer manually before anything else.' : 'Stale: inputs changed after this act was created. Create a new one to collect new signatures.'}</p>}
            {st === 'verification_failed' && <p className="error">The exported record did not match this act. Balances were not changed.</p>}
            {done && (
              <>
                {r.mode === 'testnet'
                  ? <p className="hint">The recipient confirmed the testnet payment and the signed record verified in this browser, so the documents are closed once. Nothing is posted to 1C.</p>
                  : <p className="hint">Simulated settlement: no funds moved. The documents are closed once in this workspace; nothing is posted to 1C.</p>}
                {r.txid && r.mode === 'testnet' && <p className="hint mono">TXID <a href={EXPLORER_TX + r.txid} target="_blank" rel="noreferrer">{r.txid}</a></p>}
                <div className="frame-actions"><button onClick={() => exportRecord(r)}>Download signed record</button></div>
              </>
            )}
            {!done && <p className="hint">Single-device demo: each link opens that company's signing page with its own app key.</p>}
          </Panel>
        );
      })}
    </div>
  );
}

// Settings / wallets: which wallet each group member settles with. Only the recipient's
// address matters to the protocol, and it is fixed on the coordinator; this page shows it
// and lets the company check it against its own wallet.
function RatePanel({ update }: Pick<Ctx, 'update'>) {
  const [v, setV] = useState(String(usdPerZec()));
  const n = Number(v);
  const ok = Number.isFinite(n) && n > 0;
  return (
    <Panel title="Dollar equivalent" right={`1 ZEC ≈ ${usd('100000000')}`}>
      <p className="sub compact-sub">Reference rate<span className="soft">TAZ is test ZEC and has no market price. Dollar amounts show what the same sum would be worth in ZEC at this rate. Signatures, memos and payments stay in TAZ.</span></p>
      <label className="field">USD per 1 ZEC
        <input value={v} inputMode="decimal" onChange={(e) => {
          setV(e.target.value);
          const x = Number(e.target.value);
          if (Number.isFinite(x) && x > 0) { setUsdPerZec(x); update((s) => ({ ...s })); }
        }} />
      </label>
      {!ok && <p className="bad">Enter a positive number, for example 600.</p>}
    </Panel>
  );
}

function Settings({ state, update, me, bAddress }: Ctx & { bAddress: string | null }) {
  const wallets = state.wallets ?? {};
  const set = (bin: string, v: string) => update((s) => ({ ...s, wallets: { ...(s.wallets ?? {}), [bin]: v.trim() } }));
  return (
    <div className="ws-col enter ws-narrow">
      {DIRECTORY.filter((d) => d.role).map((d) => {
        const v = wallets[d.bin] ?? '';
        const role = d.role;
        return (
          <Panel key={d.bin} title={`${d.name}${d.bin === me ? ' (you)' : ''}`} right={role === 'A' ? 'pays the remainder' : role === 'B' ? 'receives the remainder' : 'no transfer in this cycle'}>
            {role === 'B' && (
              <>
                <p className="sub compact-sub">Settlement address<span className="soft">Set on the coordinator before any act is signed. It is written into the netting act all three companies sign, and no other address is accepted.</span></p>
                <p className="mono small wrap-any">{bAddress ?? 'Not configured: put ZN_B_ADDRESS in .env and restart the server.'}</p>
              </>
            )}
            {role !== 'C' && (
              <label className="field">{role === 'B' ? 'Paste the receiving address from your own wallet to check it' : 'Wallet address this company pays from'}
                <input value={v} onChange={(e) => set(d.bin, e.target.value)} placeholder="utest1..." />
              </label>
            )}
            {role === 'B' && v && <p className={v === bAddress ? 'ok' : 'bad'}>{v === bAddress ? 'Matches the configured settlement address.' : 'Does not match the configured settlement address. Do not sign until this is resolved.'}</p>}
            {role === 'A' && v && (/^utest1[a-z0-9]+$/.test(v) ? <p className="ok">Shown next to the payment request, so the payment leaves the right wallet.</p> : <p className="bad">A testnet unified address starts with utest1.</p>)}
            {role === 'C' && <p className="hint">The net balance of {d.name} in this cycle is zero: it neither pays nor receives, so no wallet is needed.</p>}
          </Panel>
        );
      })}
      <RatePanel update={update} />
      <Panel title="What the app never asks for">
        <p className="hint">No seed phrase, spending key or viewing key. Each company pays from its own wallet; the app records the TXID copied from it, and the recipient confirms what its wallet shows.</p>
      </Panel>
    </div>
  );
}
