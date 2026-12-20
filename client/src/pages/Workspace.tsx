import { useEffect, useMemo, useState } from 'react';
import { ledgerTotals, type DiscoveryPayment, type Obligation, type ObligationStatus, type Opportunity } from '../../../shared/discovery.js';
import { isHex64 } from '../../../shared/encoding.js';
import { ADVANCE_MEMO_RE, NETWORK, PARTIES, type Party } from '../../../shared/netting.js';
import { verifyRecord, type SettlementRecord } from '../../../shared/record.js';
import { parseAmount } from '../../../shared/zip321.js';
import { api, STATUS_LABEL, type Status } from '../api';
import { AS_OF, companyName, DIRECTORY } from '../business/demoData';
import { SAMPLE_CSV, TOKENS } from '../business/samples';
import { startApprovals } from '../business/startRound';
import { useDemoState, type DemoState, type SettleMode, type StartedRound } from '../business/state';
import { SIMULATED_ADVANCE } from '../fixtures';
import { parseBusinessCsv, TEMPLATE_HEADER, type ImportResult } from '../ledger/businessImport';
import { Network, type EdgeSpec } from '../Network';
import { applyCompanyNames, ErrorLine, errText, Json, Panel, Shell, taz, type Tone } from '../ui';

type Tab = 'overview' | 'obligations' | 'opportunities' | 'settlements';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['obligations', 'Obligations'], ['opportunities', 'Opportunities'], ['settlements', 'Settlements']];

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
  const [testnetAvailable, setTestnetAvailable] = useState(false);
  useEffect(() => { api.config().then((c) => setTestnetAvailable(c.testnetAvailable)).catch(() => setTestnetAvailable(false)); }, []);
  const mode: SettleMode = state.mode ?? 'simulation';
  const switchMode = (next: SettleMode) => {
    if (next === mode) return;
    // Invites of a live testnet round exist only in this state; dropping them strands the round.
    if (state.rounds.some((r) => r.mode === 'testnet' && !r.applied && !['rejected', 'verification_failed'].includes(r.status))) {
      return setError('A testnet round is still open. Finish it before switching; its invites exist only in this browser.');
    }
    if (!confirm_(`Switch settlement to ${next === 'testnet' ? 'Testnet' : 'Simulation'}? Recorded payments, wallet checks, rounds and settled marks are cleared. Imported ledgers stay.`)) return;
    setError(null);
    update((s) => ({ ...s, mode: next, payments: {}, walletChecked: {}, rounds: [], settled: [], declined: [] }));
  };

  const tone: Tone = mine.some((o) => o.status === 'disputed') && !opp ? 'coral' : opp?.executable || settledRound ? 'mint' : 'amber';
  const ctx = { state, update, me: me.bin, mine, opp, opportunities, setError, setTab, settledRound, mode, testnetAvailable };

  return (
    <Shell tone={tone} progress={progressOf(state, me.bin, opp)} count={`${me.name} / ${COMPANY_STATUS[me.status]}`}
      meta={
        <>
          <span>BIN {me.bin}</span><span className="sep">/</span><span>As of 20.12.2026</span><span className="sep">/</span>
          <span className="flag-sim">Business demo / synthetic companies</span>
          <label className="role-switch">Settlement
            <select value={mode} onChange={(e) => switchMode(e.target.value as SettleMode)}>
              <option value="simulation">Simulation</option>
              <option value="testnet" disabled={!testnetAvailable && mode !== 'testnet'}>Testnet{testnetAvailable ? '' : ' (not configured)'}</option>
            </select>
          </label>
          <label className="role-switch">View as
            <select value={state.activeBin} onChange={(e) => update((s) => ({ ...s, activeBin: e.target.value }))}>
              {DIRECTORY.filter((d) => d.role).map((d) => <option key={d.bin} value={d.bin}>{d.name}</option>)}
            </select>
          </label>
        </>
      }>
      <div className="ws-head enter" key={me.bin}>
        <div className="eyebrow"><span>Finance manager</span><span className="sep">/</span><span>{me.name}</span></div>
        <h1 className="headline compact">Which invoices can we clear<span className="second">without paying twice?</span></h1>
        <p className="hint">Demo context: this browser holds all three synthetic ledgers so one presenter can switch roles. In a real group each company sees only its own rows.</p>
      </div>
      <div className="tabs ws-tabs" role="tablist">
        {TABS.map(([t, label]) => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label}</button>)}
        <a className="advanced" href="#/walkthrough">Advanced / open existing round</a>
      </div>
      <ErrorLine error={error} />
      {tab === 'overview' && <Overview {...ctx} />}
      {tab === 'obligations' && <Obligations {...ctx} reset={reset} />}
      {tab === 'opportunities' && <Opportunities {...ctx} />}
      {tab === 'settlements' && <Settlements {...ctx} />}
    </Shell>
  );
}

function progressOf(state: DemoState, bin: string, opp: Opportunity | null) {
  if (!state.snapshots[bin]) return 0.1;
  if (state.rounds.some((r) => r.applied)) return 1;
  if (state.rounds.length) return 0.8;
  if (opp?.executable) return 0.6;
  return 0.35;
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
}

function Kpi({ label, value, note, tone }: { label: string; value: string; note: string; tone?: string }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className={`kpi-value ${tone ?? ''}`}>{value}<span className="unit">TAZ</span></div>
      <div className="hint">{note}</div>
    </div>
  );
}

function Overview(ctx: Ctx) {
  const { state, me, mine, opp, setTab, update, settledRound } = ctx;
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
  return (
    <div className="enter">
      <div className="kpis">
        <Kpi label="Payables" value={taz(totals.payables)} note="Per your ledger, minus your confirmed payments" />
        <Kpi label="Receivables" value={taz(totals.receivables)} note="Per your ledger; not all confirmed by counterparties" />
        <Kpi label="Eligible for offset" value={taz(offset)} tone={opp?.executable ? 'ok' : opp ? 'warn' : ''} note={opp ? (opp.executable ? 'Selected documents in one cycle' : 'Estimate only') : 'No cycle found yet'} />
      </div>
      <div className="ws-grid">
        <div className="ws-col">
          {settledRound && !opp ? <SettledCard round={settledRound} me={me} /> : <OpportunityCard {...ctx} />}
          <PaymentsPanel {...ctx} />
        </div>
        <div className="ws-col">
          <ObligationTable rows={mine} me={me} compact />
          <label className="check-line small-note">
            <input type="checkbox" checked={state.almatyResponse} onChange={(e) => update((s) => ({ ...s, almatyResponse: e.target.checked }))} />
            Use the synthetic counterpart response from Almaty Steel for INV-04
          </label>
        </div>
      </div>
    </div>
  );
}

function myRemainder(opp: Opportunity, me: string) {
  const p = BigInt(opp.positions[me] ?? '0');
  if (p < 0n) return { text: `${taz((-p).toString())} TAZ left to pay`, tone: 'warn' };
  if (p > 0n) return { text: `${taz(p.toString())} TAZ to receive`, tone: 'ok' };
  return { text: 'Nothing left to pay', tone: 'ok' };
}

function OpportunityCard({ opp, me, mine, state, update, setTab }: Ctx) {
  if (!opp) {
    const disputed = mine.filter((o) => o.status === 'disputed');
    return (
      <Panel title="Netting opportunity" right={<span className="bad">none yet</span>}>
        <p className="sub">No cycle with matched documents includes {companyName(me)}.<span className="soft">{disputed.length ? `Blocked by ${disputed.map((o) => `${o.documentNo}: ${o.reason}`).join(' ')}` : 'Counterparties may still need to upload or confirm documents.'}</span></p>
      </Panel>
    );
  }
  const rest = myRemainder(opp, me);
  const round = [...state.rounds].reverse().find((r) => r.oppId === opp.id);
  return (
    <section className={`panel opp ${opp.executable ? 'opp-ready' : ''}`}>
      <div className="panel-head"><span>Netting opportunity / selected documents</span><span className={opp.executable ? 'ok' : 'warn'}>{opp.executable ? 'ready for approval' : 'estimate only'}</span></div>
      <div className="opp-figures">
        <div><div className="opp-big ok">{taz(opp.offsetPerCompany)} TAZ</div><div className="label">can be offset</div></div>
        <div><div className={`opp-big ${rest.tone}`}>{rest.text.replace(/ TAZ.*/, ' TAZ')}</div><div className="label">{rest.text.replace(/^[\d.]+ TAZ /, '')}</div></div>
      </div>
      <p className="sub">Offset {taz(opp.offsetPerCompany)} TAZ of your payables. {opp.transfers.length ? `One transfer of ${taz(opp.transferTotal)} TAZ remains for these three invoices.` : 'No transfer remains for these three invoices.'}</p>
      <ul className="local-list">
        {opp.edges.filter((e) => e.obligation.debtor === me || e.obligation.creditor === me).map((e) => (
          <li key={e.obligation.key}><span>{e.obligation.documentNo} {e.obligation.debtor === me ? `to ${companyName(e.obligation.creditor)}` : `from ${companyName(e.obligation.debtor)}`}</span><span className="num">{taz(e.open)}</span></li>
        ))}
        {mine.filter((o) => !opp.edges.some((e) => e.obligation.key === o.key)).map((o) => (
          <li key={o.key} className="excluded"><span>{o.documentNo} excluded</span><span className="muted-note">{o.reason}</span></li>
        ))}
      </ul>
      {opp.blockers.map((b) => <p key={b} className="hint warn">{b}</p>)}
      {round && <p className="hint">Round {round.roundId.slice(0, 8)}: {STATUS_LABEL[round.status as Status] ?? round.status}</p>}
      <div className="frame-actions">
        <button className="primary" onClick={() => setTab('opportunities')}>Review opportunity</button>
        <button className="ghost" onClick={() => update((s) => ({ ...s, declined: [...s.declined, opp.id] }))}>Decline</button>
      </div>
    </section>
  );
}

function SettledCard({ round, me }: { round: StartedRound; me: string }) {
  return (
    <section className="panel opp opp-ready">
      <div className="panel-head"><span>{round.mode === 'testnet' ? 'Testnet settlement' : 'Simulated settlement'}</span><span className="ok">closed once</span></div>
      <div className="opp-figures">
        <div><div className="opp-big ok">{round.keys.length} documents</div><div className="label">closed by the signed plan</div></div>
        <div><div className="opp-big">{taz((BigInt(round.positions[me] ?? '0') < 0n ? -BigInt(round.positions[me]) : BigInt(round.positions[me] ?? '0')).toString())} TAZ</div><div className="label">{BigInt(round.positions[me] ?? '0') < 0n ? 'paid in one transfer' : BigInt(round.positions[me] ?? '0') > 0n ? 'received' : 'no transfer'}</div></div>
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
  const [f, setF] = useState({ txid: '', amount: '', memo: '', confirmations: '1' });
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
    const memo = f.memo.trim();
    const token = ADVANCE_MEMO_RE.exec(memo)?.[1];
    const doc = token ? mine.find((o) => TOKENS[o.documentNo] === token) : undefined;
    const confirmations = Number(f.confirmations);
    let units = '';
    try { units = parseAmount(f.amount.trim()); } catch { /* reported below */ }
    const problem = !isHex64(txid) ? 'TXID must be 64 hex characters, as the wallet shows it.'
      : !units || units === '0' ? 'Amount must be in TAZ, for example 0.004.'
      : !token ? 'Memo must be ZN2:P:<32 hex token>, exactly as it was sent.'
      : !doc ? 'This memo token does not belong to any of your documents.'
      : !Number.isSafeInteger(confirmations) || confirmations < 1 ? 'Wait for at least 1 confirmation in the wallet.'
      : !confirmNotInExport ? 'Confirm that this payment is not already reflected in your export.'
      : records.some((r) => r.txid === txid && (r.units !== units || r.memo !== memo)) ? 'This TXID is already recorded with different values. Check the wallet.'
      : null;
    if (problem) return setError(problem);
    setError(null);
    const rec: DiscoveryPayment = { txid, units, memo, confirmations, shielded: true, network: NETWORK, recipientBin: doc!.creditor, source: 'manual' };
    update((s) => ({ ...s, payments: { ...s.payments, [me]: [...(s.payments[me] ?? []).filter((r) => r.txid !== txid), rec] } }));
    setF({ txid: '', amount: '', memo: '', confirmations: '1' });
  };
  const remove = (txid: string) => update((s) => ({ ...s, payments: { ...s.payments, [me]: (s.payments[me] ?? []).filter((r) => r.txid !== txid) } }));
  const checked = !!state.walletChecked[me];
  return (
    <Panel title={`${companyName(me)} / wallet check`} right={checked ? <span className="ok">payments checked</span> : <span className="warn">not checked</span>}>
      {records.length === 0 && <p className="hint">No earlier shielded payments recorded.</p>}
      {records.map((r) => (
        <div key={r.txid} className="pay-line">
          <span className="num">{me === r.recipientBin ? '+' : '-'}{taz(r.units)} TAZ</span>
          <span className="memo small">{r.memo}</span>
          <span className={`pill ${r.source === 'simulation' ? 'warn' : ''}`}>{r.source === 'manual' ? `wallet / ${r.confirmations} conf` : r.source}</span>
          <button className="small ghost" onClick={() => remove(r.txid)}>Remove</button>
        </div>
      ))}
      {mode === 'testnet' && (
        <>
          <p className="hint">Testnet: type an earlier payment exactly as {companyName(me)}'s own wallet shows it. Sent and received payments are both recorded by each side.</p>
          <label className="field">TXID<input value={f.txid} onChange={(e) => setF({ ...f, txid: e.target.value })} placeholder="64 hex characters" /></label>
          <label className="field">Amount, TAZ<input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.004" /></label>
          <label className="field">Memo<input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="ZN2:P:..." /></label>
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
        <thead><tr><th>Document</th><th>Counterparty</th>{!compact && <th>Original</th>}<th>Open</th><th>Status</th></tr></thead>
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
                <td className="num">{o.status === 'settled' || side.open === '0' ? taz('0') : `${sign}${taz(side.open)}`}</td>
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

function Obligations(ctx: Ctx & { reset: () => void }) {
  const { state, update, me, mine, reset, setError } = ctx;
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
    <div className="ws-grid enter">
      <div className="ws-col">
        <Panel title="Import ledger" right={current ? `${current.file} / ${current.source}` : 'empty'}>
          <div className="frame-actions">
            <label className="button primary-outline">Import ledger (CSV)<input type="file" accept=".csv,text/csv" hidden onChange={(e) => { read(e.target.files?.[0]); e.target.value = ''; }} /></label>
            <button onClick={sample}>Load sample for {company.name}</button>
            <button className="ghost" onClick={() => download('z-netting-ledger-template.csv', `${TEMPLATE_HEADER}\n${company.bin},${AS_OF},000000000002,KazBeton,INV-01,2026-12-08,payable,0.100,TAZ\n`)}>Download template</button>
          </div>
          {others.length > 0 && <p className="hint">{others.map(([bin]) => companyName(bin)).join(' and ')} use sample data. Your import does not change theirs.</p>}
          <p className="hint">Open balances as of 20.12.2026, before any payment you will apply separately. Template columns: {TEMPLATE_HEADER}.</p>
        </Panel>
        {preview && <ImportPreview preview={preview} company={company.bin} onConfirm={confirm} onCancel={() => setPreview(null)} />}
        <Panel title="Demo controls" right="this browser only">
          <div className="frame-actions">
            <button className="danger" onClick={() => { if (confirm_('Clear all demo ledgers, payments and rounds in this browser?')) reset(); }}>Clear demo data</button>
            <button className="ghost" onClick={() => update((s) => { const { [me]: _, ...rest } = s.snapshots; return { ...s, snapshots: rest }; })}>Remove {company.name} ledger</button>
          </div>
        </Panel>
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
            <dt>To pay</dt><dd className="num left">{taz(pay.toString())} TAZ</dd>
            <dt>To receive</dt><dd className="num left">{taz(rec.toString())} TAZ</dd>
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

function Opportunities({ opp, me, state, update, setError, setTab, mode, testnetAvailable }: Ctx) {
  const [network, setNetwork] = useState(false);
  const [after, setAfter] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!opp) return <div className="enter"><Panel title="Netting opportunity" right={<span className="bad">none yet</span>}><p className="sub">No executable or estimated cycle includes {companyName(me)}.<span className="soft">Check the Obligations tab for disputed or pending documents.</span></p></Panel></div>;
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
      setTab('settlements');
      setError(null);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const active = state.rounds.find((r) => r.oppId === opp.id && r.inputsVersion === opp.inputsVersion && !['rejected'].includes(r.status));
  return (
    <div className="ws-grid enter">
      <div className="ws-col">
        <Panel title="Review / selected documents" right={network ? 'whole sample network' : `${companyName(me)} documents`}>
          <table className="compare">
            <thead><tr><th>Document</th><th>Original</th><th>Paid earlier</th><th>Offset</th><th>Remaining</th></tr></thead>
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
            <dt>Cycle total</dt><dd>{taz(opp.originalTotal)} TAZ in three invoices, {taz(opp.paidTotal)} paid earlier, {taz(opp.openTotal)} open</dd>
            <dt>Offset</dt><dd>{taz(opp.offsetPerCompany)} TAZ per company, {taz(opp.nettedTotal)} across the cycle</dd>
            <dt>Transfer</dt><dd>{opp.transfers.length ? opp.transfers.map((t) => `${companyName(t.from)} pays ${companyName(t.to)} ${taz(t.units)} TAZ`).join('; ') : 'none'}</dd>
            {BigInt(opp.openTotal) > 0n && <><dt>Volume</dt><dd>Transfers down {((Number(BigInt(opp.openTotal) - BigInt(opp.transferTotal)) / Number(opp.openTotal)) * 100).toFixed(2)}% for the open obligations of this cycle only. Fees not included.</dd></>}
          </dl>
          {opp.blockers.map((b) => <p key={b} className="hint warn">{b}</p>)}
          <div className="frame-actions">
            <button className="primary" disabled={!opp.executable || busy || !!active || (mode === 'testnet' && !testnetAvailable)} onClick={start}>{active ? 'Round already started' : busy ? 'Starting...' : 'Start approvals'}</button>
            <button onClick={() => setNetwork((v) => !v)}>{network ? 'Hide sample network' : 'Show sample network'}</button>
          </div>
          {mode === 'testnet'
            ? <p className="hint">Start approvals opens a testnet round with three app keys in this browser. {companyName(DIRECTORY.find((d) => d.role === 'A')!.bin)} pays the remainder from its own wallet; this app never holds funds or keys.</p>
            : <p className="hint">Start approvals opens an ordinary Simulation round with three app keys in this browser. Reviewing never moves funds.</p>}
        </Panel>
      </div>
      <div className="ws-col">
        {network && (
          <Panel title="Sample network / demo only" right={<span className="tabs inline"><button className={!after ? 'active' : ''} onClick={() => setAfter(false)}>Before</button><button className={after ? 'active' : ''} onClick={() => setAfter(true)}>After</button></span>}>
            <Network edges={graph} caption={after ? 'Faded edges are cleared by the offset' : 'Open balances after the earlier payment'} />
          </Panel>
        )}
        <Panel title="What goes to the coordinator" right={<span className="accent">positions only</span>}>
          <Json value={coordinatorSees} />
          <p className="hint">No BIN, document number, ledger row or earlier payment is sent. ZN2 signs positions and the payment, not each document.</p>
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

function Settlements({ state, me, setError, opportunities, mode }: Ctx) {
  const opps = state.rounds;
  if (!opps.length) return <div className="enter"><Panel title="Settlements" right="none"><p className="hint">No round started yet. Review an opportunity and start approvals.</p></Panel></div>;
  const exportRecord = async (r: StartedRound) => {
    try { download(`z-netting-${r.roundId}.json`, JSON.stringify(await api.exportRecord(r.roundId, r.invites.A), null, 2), 'application/json'); }
    catch (e) { setError(errText(e)); }
  };
  return (
    <div className="ws-grid enter">
      <div className="ws-col">
        {[...opps].reverse().map((r) => {
          const done = r.applied;
          // Inputs changed after the round started: the old plan must not be used further.
          const current = opportunities.find((o) => o.id === r.oppId);
          const stale = !done && (!current || current.inputsVersion !== r.inputsVersion);
          const issued = ['approved', 'awaiting_recipient', 'needs_review'].includes(r.status);
          return (
            <Panel key={r.roundId} title={`Round ${r.roundId.slice(0, 8)} / ${r.keys.map((k) => k.split('#')[1]).join(', ')}`} right={<span className={done ? 'ok' : r.status === 'verification_failed' || r.status === 'rejected' ? 'bad' : 'warn'}>{done ? (r.mode === 'testnet' ? 'Testnet settlement' : 'Simulated settlement') : `${STATUS_LABEL[r.status as Status] ?? r.status}${r.mode === 'testnet' ? ' / testnet' : ''}`}</span>}>
              <p className="hint">Single-device demo: all three companies sign in this browser with separate app keys. Open each profile in its own tab.</p>
              {stale && <p className="error">{issued ? 'Paused: inputs changed after a payment request was issued. Check the earlier transfer manually before anything else.' : 'Stale: inputs changed after this round started. Start a new round to get new signatures.'}</p>}
              {!done && (!stale || issued) && (
                <div className="frame-actions">
                  {PARTIES.map((p: Party) => {
                    const bin = DIRECTORY.find((d) => d.role === p)!.bin;
                    return <a key={p} className={`button ${bin === me ? 'primary-outline' : ''}`} href={`#/round/${r.roundId}/${p}`} target="_blank" rel="noreferrer">Open as {companyName(bin)}</a>;
                  })}
                </div>
              )}
              {done && (
                <>
                  {r.mode === 'testnet'
                    ? <p className="sub">Recipient confirmed the testnet payment.<span className="soft">The signed record verified in this browser, so the selected documents are closed once. Other documents stay open; nothing is posted to 1C.</span></p>
                    : <p className="sub">Simulated settlement complete.<span className="soft">The selected documents are closed once in this workspace. Other documents stay open; nothing is posted to 1C.</span></p>}
                  {r.txid && r.mode === 'testnet' && <p className="hint mono">TXID <a href={EXPLORER_TX + r.txid} target="_blank" rel="noreferrer">{r.txid}</a></p>}
                  <div className="frame-actions"><button onClick={() => exportRecord(r)}>Download settlement record</button></div>
                </>
              )}
              {r.status === 'verification_failed' && <p className="error">The exported record did not match this round. Balances were not changed.</p>}
            </Panel>
          );
        })}
      </div>
      <div className="ws-col">
        <Panel title="How the round runs" right={mode === 'testnet' ? 'Testnet' : 'Simulation'}>
          <ol className="steps-list">
            <li>Each company checks its two documents and signs its net position.</li>
            <li>All three approve the same plan hash.</li>
            <li>{mode === 'testnet' ? 'Astana Construction pays from its own wallet using the ZIP-321 request and records the TXID.' : 'Astana Construction gets the ZIP-321 request; the demo records a simulated TXID.'}</li>
            <li>{mode === 'testnet' ? 'KazBeton checks the incoming payment in its own wallet and signs the receipt.' : 'KazBeton matches the payment and signs the receipt.'}</li>
            <li>This workspace verifies the signed record and closes the documents once.</li>
          </ol>
          {mode === 'simulation' && <p className="hint">For a real testnet payment switch Settlement to Testnet in the header. Simulated payments, receipts and TXIDs never carry over to testnet.</p>}
        </Panel>
      </div>
    </div>
  );
}
