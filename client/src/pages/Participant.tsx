import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { isHex64 } from '../../../shared/encoding.js';
import { NETWORK, PARTIES, reconcile, type Party, type Plan } from '../../../shared/netting.js';
import {
  approvedMemo, approveMessage, fingerprint, planHash, positionMessage, receiptMismatches, receivedMessage,
  rejectMessage, signMessage, type ReceivedFields,
} from '../../../shared/protocol.js';
import { verifyRecord, type SettlementRecord } from '../../../shared/record.js';
import { formatUnits, parseAmount, paymentUri } from '../../../shared/zip321.js';
import { api, STATUS_LABEL, type RoundView } from '../api';
import { FIXTURE_CSV, SIMULATED_ADVANCE } from '../fixtures';
import { createLocal, loadLocal, rolesInThisBrowser, saveLocal, type Local, type LocalRecord } from '../identity/store';
import { parseInvoiceCsv } from '../ledger/csv';
import { ApprovalRing, Network } from '../Network';
import { applyCompanyNames, COMPANY, Copy, ErrorLine, errText, Frame, Hash, Json, Logo, ModeFlag, Panel, Positions, Shell, signedTaz, taz, tazUsd, usd, type Tone } from '../ui';

const STEPS = ['Ledger', 'Earlier payments', 'Position', 'Signed plan', 'Settlement', 'Receipt'] as const;

// One join per invite per page load, even if React runs the effect twice (StrictMode),
// so a single key pair is created, stored and pinned.
const joining = new Map<string, Promise<Party>>();
function joinOnce(roundId: string, invite: string): Promise<Party> {
  const key = `${roundId}/${invite}`;
  if (!joining.has(key)) {
    joining.set(key, (async () => {
      const role = invite.slice(0, 1) as Party;
      if (!PARTIES.includes(role)) throw new Error('This invite link is not valid.');
      const local = (await loadLocal(roundId, role)) ?? (await createLocal({ roundId, role, invite }, parseInvoiceCsv(role, FIXTURE_CSV[role])));
      await api.join(roundId, invite, local.publicKey);
      return role;
    })());
  }
  return joining.get(key)!;
}

// Joining pins this browser's new key to the invite. The role comes from the invite.
export function Join({ roundId, invite }: { roundId: string; invite: string }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    joinOnce(roundId, invite).then((role) => location.replace(`#/round/${roundId}/${role}`), (e) => setError(errText(e)));
  }, [roundId, invite]);
  return (
    <Shell tone={error ? 'coral' : 'amber'} progress={0.02} count="Joining" meta={<span>Pinning a new signing key</span>}>
      <Frame step="00" label="Join" title="Creating your" second="signing key."
        sub="The private key is generated in this browser and never leaves it." soft={error ?? 'One moment.'} aside={<span />} />
    </Shell>
  );
}

// Furthest step the round allows; while collecting, the first three are local work.
function reachableStep(v: RoundView): number {
  switch (v.status) {
    case 'collecting': return 2;
    case 'review': case 'rejected': case 'closed_without_payment': return 3;
    case 'approved': return 4;
    default: return 5;
  }
}

export function Participant({ roundId, role }: { roundId: string; role: Party }) {
  const [local, setLocal] = useState<Local | null>(null);
  const [view, setView] = useState<RoundView | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const [tone, setTone] = useState<Tone>('amber');
  applyCompanyNames(local?.invoiceSource === 'business demo selection');

  useEffect(() => {
    loadLocal(roundId, role).then((l) => (l ? setLocal(l) : setError('This browser has no key for this company. Open the invite link first.')));
    rolesInThisBrowser(roundId).then((r) => setShared(r.length > 1));
  }, [roundId, role]);

  const refresh = useCallback(async () => {
    if (!local) return;
    try { setView(await api.round(roundId, local.membership.invite)); } catch (e) { setError(errText(e)); }
  }, [local, roundId]);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  // Follow the round: when its status moves on, show the step that status calls for.
  const status = view?.status;
  useEffect(() => { setStep(null); }, [status]);

  const update = async (next: Local) => { await saveLocal(next); setLocal(next); };
  const business = local?.invoiceSource === 'business demo selection';
  if (!local || !view) {
    return (
      <SignLayout tone={error ? 'coral' : 'amber'} roundId={roundId} business={business} meta={<span>Signing as {COMPANY[role]}</span>}>
        <Frame step="00" label="Loading" title="Loading" second="your round." sub={error ?? 'Reading local keys and round state.'} aside={<span />} />
      </SignLayout>
    );
  }
  const submitted = view.positions[role]?.submitted;
  const auto = reachableStep(view);
  const preferred = view.status === 'collecting' && !submitted ? 0 : auto;
  const current = step === null ? preferred : Math.min(step, auto);
  const ctx: Ctx = { local, view, role, update, refresh, setError };
  const Step = STEP_VIEWS[current];

  return (
    <SignLayout tone={tone} roundId={roundId} business={business}
      meta={<><span>Signing as <strong>{COMPANY[role]}</strong></span><span>Status: {STATUS_LABEL[view.status]}</span><ModeFlag mode={view.mode} />{shared && <span className="flag-sim">Single-device demo</span>}</>}>
      <div className="steps" role="tablist">
        {STEPS.map((s, i) => (
          <button key={s} className={i === current ? 'current' : i < auto ? 'done' : ''} disabled={i > auto} onClick={() => setStep(i)}>{i + 1}. {s}</button>
        ))}
      </div>
      <Step key={current} ctx={ctx} index={current} onTone={setTone} />
      <ErrorLine error={error} />
    </SignLayout>
  );
}

// Same chrome as the accounting workspace, so the act opened from its checklist reads
// as part of the same application.
function SignLayout({ tone, roundId, business, meta, children }: { tone: Tone; roundId: string; business: boolean; meta: ReactNode; children: ReactNode }) {
  return (
    <div className={`app sign-page tone-${tone}`}>
      <header className="app-top">
        <div className="sign-title">
          <a className="brand" href="#/"><Logo />Z-Netting</a>
          <span>Netting act {roundId.slice(0, 8)}</span>
          {business && <a className="back" href="#/">Back to workspace</a>}
        </div>
        <div className="top-meta">{meta}</div>
      </header>
      <main className="app-content">{children}</main>
    </div>
  );
}

interface Ctx {
  local: Local;
  view: RoundView;
  role: Party;
  update: (l: Local) => Promise<void>;
  refresh: () => Promise<void>;
  setError: (e: string | null) => void;
}
interface FrameContent { tone: Tone; title: ReactNode; second?: ReactNode; sub?: ReactNode; soft?: ReactNode; actions?: ReactNode; aside: ReactNode }

// Each step is a real component so its hooks keep a stable order; it reports its
// colour tone to the shell, which tints the whole frame.
function asStep(fn: (ctx: Ctx) => FrameContent) {
  return function Step({ ctx, index, onTone }: { ctx: Ctx; index: number; onTone: (t: Tone) => void }) {
    const c = fn(ctx);
    useEffect(() => onTone(c.tone), [c.tone, onTone]);
    return <Frame step={String(index + 1).padStart(2, '0')} label={STEPS[index]} {...c} />;
  };
}

function localResult(local: Local) {
  try { return { ok: true as const, ...reconcile(local.membership.role, local.invoices, local.records) }; } catch (e) { return { ok: false as const, error: errText(e) }; }
}

// 01 Ledger: the company's own invoices, built-in or from its own CSV.
function Ledger({ local, role, update, setError, view }: Ctx): FrameContent {
  const locked = view.positions[role]?.submitted;
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const invoices = parseInvoiceCsv(role, await file.text());
      await update({ ...local, invoices, invoiceSource: 'uploaded CSV' });
      setError(null);
    } catch (e) { setError(`CSV refused before anything was sent: ${errText(e)}`); }
  };
  return {
    tone: 'amber', title: `${COMPANY[role]}'s ledger.`, second: 'Stays local.',
    sub: 'These invoices are read and checked locally.', soft: 'The coordinator never receives a row of this table.',
    actions: !locked && (
      <label className="button">Load own CSV<input type="file" accept=".csv,text/csv" hidden onChange={(e) => onFile(e.target.files?.[0])} /></label>
    ),
    aside: (
      <Panel title="Local invoices" right={<span className="lock">{local.invoiceSource}</span>}>
        <div className="rows">
          {local.invoices.map((i) => (
            <div className="row" key={i.invoiceId}>
              <span className="k">{i.from === role ? i.to : i.from}</span>
              <span>{i.invoiceId} <span className="note">{i.from === role ? `We owe ${COMPANY[i.to]}` : `${COMPANY[i.from]} owes us`} / token {i.token.slice(0, 8)}...</span></span>
              <span className={`num ${i.from === role ? 'neg' : 'pos'}`}>{i.from === role ? '-' : '+'}{taz(i.units)}</span>
            </div>
          ))}
        </div>
      </Panel>
    ),
  };
}

// 02 Earlier payments: what this company reads in its own wallet, typed in by hand.
function EarlierPayments({ local, view, role, update, setError }: Ctx): FrameContent {
  const blank = { txid: '', amount: '', memo: '', confirmations: '1', shielded: true, recipient: 'B' as Party };
  const [f, setF] = useState(blank);
  const locked = view.positions[role]?.submitted;
  const res = localResult(local);
  const add = async (rec: LocalRecord) => {
    const same = local.records.find((r) => r.txid === rec.txid);
    if (same) {
      if (JSON.stringify(same) === JSON.stringify(rec)) return setError('Already recorded. The same payment is never subtracted twice.');
      return setError('This TXID is already recorded with different values. Check the wallet.');
    }
    const next = { ...local, records: [...local.records, rec] };
    const check = localResult(next);
    if (!check.ok) return setError(`Payment not applied: ${check.error}`);
    setError(null);
    await update(next);
    setF(blank);
  };
  const submitManual = () => {
    try {
      add({ source: 'manual', network: NETWORK, shielded: f.shielded, confirmations: Number(f.confirmations), txid: f.txid.trim().toLowerCase(), memo: f.memo.trim(), recipient: f.recipient, units: parseAmount(f.amount.trim()) });
    } catch (e) { setError(errText(e)); }
  };
  return {
    tone: 'amber', title: 'Paid already?', second: 'Check wallets.',
    sub: 'Record a shielded payment whose memo names one of your invoices.', soft: 'Balances are recomputed from the original file every time.',
    actions: !locked && view.mode === 'simulation' && <button onClick={() => add({ ...SIMULATED_ADVANCE, source: 'simulation' })}>Add simulated 0.004 advance</button>,
    aside: (
      <>
        {local.records.length > 0 && (
          <Panel title={`${COMPANY[role]} / local wallet record`} right={local.records.some((r) => r.source === 'simulation') ? <span className="warn">simulation</span> : <span className="lock">manual entry</span>}>
            {local.records.map((r) => (
              <div key={r.txid}>
                <div className="big-amount">{role === r.recipient ? '+' : '-'}{taz(r.units)}<span className="unit">TAZ</span></div>
                <div className="hint">≈ {usd(r.units)} at the reference ZEC rate</div>
                <div className="label">Shielded memo</div>
                <div className="memo">{r.memo}</div>
                <div className="label">TXID</div>
                <div className="mono">{r.txid}</div>
                {res.ok && <div className="matched">Matched to {local.invoices.find((i) => r.memo.endsWith(i.token))?.invoiceId}</div>}
              </div>
            ))}
          </Panel>
        )}
        {!locked && (
          <Panel title="Add from wallet" right="manual check">
            <div className="grid-2">
              <label className="field">TXID<input value={f.txid} onChange={(e) => setF({ ...f, txid: e.target.value })} placeholder="64 hex characters" /></label>
              <label className="field">Amount, TAZ<input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.004" /></label>
              <label className="field">Memo<input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="ZN2:P:..." /></label>
              <label className="field">Confirmations<input value={f.confirmations} inputMode="numeric" onChange={(e) => setF({ ...f, confirmations: e.target.value })} /></label>
              <label className="field">Received by
                <select value={f.recipient} onChange={(e) => setF({ ...f, recipient: e.target.value as Party })}>
                  {PARTIES.map((p) => <option key={p} value={p}>{p} {COMPANY[p]}</option>)}
                </select>
              </label>
              <label className="check-line"><input type="checkbox" checked={f.shielded} onChange={(e) => setF({ ...f, shielded: e.target.checked })} />Shielded, testnet</label>
            </div>
            <div className="frame-actions"><button onClick={submitManual} disabled={!f.txid || !f.amount || !f.memo}>Apply payment</button></div>
          </Panel>
        )}
      </>
    ),
  };
}

// 03 Position: the only number that leaves the browser, signed.
function PositionStep({ local, view, role, update, refresh, setError }: Ctx): FrameContent {
  const res = localResult(local);
  const mine = view.positions[role];
  const address = role === 'B' ? view.bAddress : '';
  const body = res.ok ? { position: res.position, address, signature: '<signed in this browser on submit>' } : null;
  const submit = async () => {
    if (!res.ok) return;
    try {
      const signature = await signMessage(local.keyPair.privateKey, positionMessage({ network: view.network, roundId: view.roundId, role, position: res.position, address }));
      const sent = { position: res.position, address, signature };
      await api.position(view.roundId, local.membership.invite, sent);
      await update({ ...local, sentPosition: sent });
      setError(null);
      await refresh();
    } catch (e) { setError(errText(e)); }
  };
  const waiting = PARTIES.filter((p) => !view.positions[p]?.submitted);
  const notJoined = PARTIES.filter((p) => !view.members[p]?.joined);
  return {
    tone: res.ok ? 'mint' : 'coral',
    title: res.ok ? signedTaz(res.position) : 'Check the ledger.',
    second: res.ok ? 'Your net position.' : 'Position refused.',
    sub: !res.ok ? res.error
      : mine?.submitted ? `Submitted. Waiting for ${waiting.map((p) => COMPANY[p]).join(' and ') || 'the plan'}.`
      : notJoined.length ? `Waiting for ${notJoined.map((p) => COMPANY[p]).join(' and ')} to join before positions open.`
      : 'This signed number is all the coordinator receives.',
    soft: res.ok && role === 'B' ? 'Supply also signs its verified testnet address for the settlement.' : undefined,
    actions: res.ok && !mine?.submitted && <button className="primary" disabled={notJoined.length > 0} onClick={submit}>Sign and submit position</button>,
    aside: (
      <>
        {res.ok && (
          <Panel title="Open after reconciliation" right="TAZ">
            <div className="rows">
              {res.open.map((i) => (
                <div className="row" key={i.invoiceId}>
                  <span className="k">{i.from === role ? i.to : i.from}</span>
                  <span>{i.invoiceId}{i.applied !== '0' && <span className="note">{taz(i.original)} minus {taz(i.applied)} paid earlier</span>}</span>
                  <span className={`num ${i.from === role ? 'neg' : 'pos'}`}>{i.from === role ? '-' : '+'}{taz(i.open)}</span>
                </div>
              ))}
            </div>
            <div className="difference"><span>Net position</span><span className="num">{signedTaz(res.position)}</span></div>
          </Panel>
        )}
        {body && (
          <Panel title="Request to the coordinator" right={<span className="accent">POST /positions</span>}>
            <Json value={mine?.submitted ? (local.sentPosition ?? { submitted: true }) : body} />
          </Panel>
        )}
      </>
    ),
  };
}

function usePlanChecks(ctx: Ctx) {
  const { local, view, role } = ctx;
  const [checks, setChecks] = useState<{ label: string; ok: boolean }[]>([]);
  const [hash, setHash] = useState<string | null>(null);
  useEffect(() => {
    const plan = view.plan;
    if (!plan) return;
    (async () => {
      const h = await planHash(plan);
      const res = localResult(local);
      const mineFp = await fingerprint(local.publicKey);
      const sum = plan[3].reduce((s, r) => s + BigInt(r[2]), 0n);
      const out = [
        { label: 'Plan hash computed here equals the coordinator hash', ok: h === view.planHash },
        { label: 'Testnet and this round only', ok: plan[1] === NETWORK && plan[2] === view.roundId },
        { label: 'My position in the plan equals my local result', ok: res.ok && plan[3].find((r) => r[0] === role)?.[2] === res.position },
        { label: 'My key fingerprint is the one pinned in the plan', ok: plan[3].find((r) => r[0] === role)?.[1] === mineFp },
        { label: 'Roster matches the pinned keys of A, B and C', ok: PARTIES.every((p, i) => plan[3][i][1] === view.members[p].fingerprint) },
        { label: 'Positions sum to zero', ok: sum === 0n },
      ];
      if (plan[4].length) {
        out.push({ label: 'Settlement goes A to B, to the verified B address', ok: plan[4][2] === view.bAddress });
        out.push({ label: 'Settlement amount equals B position', ok: plan[4][3] === plan[3][1][2] });
      }
      setHash(h);
      setChecks(out);
    })();
  }, [view.plan, view.planHash, view.bAddress, view.members, view.roundId, local, role]);
  return { checks, hash };
}

// 04 Signed plan: local checks, approval, the coordinator's raw view and a tamper test.
function SignedPlan(ctx: Ctx): FrameContent {
  const { local, view, role, refresh, setError } = ctx;
  const { checks, hash } = usePlanChecks(ctx);
  const [tab, setTab] = useState<'checks' | 'coordinator' | 'tamper'>('checks');
  const [copy, setCopy] = useState('');
  const [tamper, setTamper] = useState<{ ok: boolean; text: string } | null>(null);
  const [coord, setCoord] = useState<RoundView | null>(null);
  useEffect(() => { if (tab === 'coordinator') api.coordinator(view.roundId).then(setCoord); }, [tab, view.roundId, view.status]);
  useEffect(() => { if (view.plan) setCopy(JSON.stringify(view.plan, null, 1)); }, [view.plan]);

  const approved = PARTIES.filter((p) => view.approvals[p]?.decision === 'approve');
  const rejected = PARTIES.filter((p) => view.approvals[p]?.decision === 'reject');
  const mine = view.approvals[role];
  const allOk = checks.length > 0 && checks.every((c) => c.ok);
  const keys = Object.fromEntries(PARTIES.map((p) => [p, view.members[p].publicKey])) as Record<Party, string>;
  const sigs = Object.fromEntries(PARTIES.map((p) => [p, view.approvals[p]?.signature ?? null]));

  const decide = async (decision: 'approve' | 'reject') => {
    if (!hash || hash !== view.planHash) return setError('Plan hash mismatch: refusing to sign.');
    try {
      const build = decision === 'approve' ? approveMessage : rejectMessage;
      const signature = await signMessage(local.keyPair.privateKey, build({ network: view.network, roundId: view.roundId, role, planHash: hash }));
      await api.approval(view.roundId, local.membership.invite, { decision, planHash: hash, signature });
      setError(null);
      await refresh();
    } catch (e) { setError(errText(e)); }
  };
  const verifyCopy = async () => {
    try {
      const plan = JSON.parse(copy) as Plan;
      const memo = await approvedMemo(plan, sigs, keys);
      setTamper({ ok: true, text: `Valid plan. All three signatures match${memo ? `; memo ${memo.slice(0, 18)}...` : ''}.` });
    } catch (e) { setTamper({ ok: false, text: `Invalid plan: ${errText(e)}` }); }
  };

  if (view.status === 'rejected') {
    return {
      tone: 'coral', title: 'Round', second: 'blocked.',
      sub: view.reason === 'UNBALANCED' ? 'The three positions do not sum to zero.' : `Stopped: ${view.reason}.`,
      soft: 'No payment can be requested. Recheck locally and start a new round.',
      aside: view.plan ? <ApprovalRing approved={approved} rejected={rejected} /> : <Positions tone="coral" positions={Object.fromEntries(PARTIES.map((p) => [p, view.positions[p]?.position])) as Record<Party, string>} />,
    };
  }
  const zero = view.plan && view.plan[4].length === 0;
  const done = view.status === 'closed_without_payment';
  return {
    tone: done || approved.length === 3 ? 'mint' : 'amber',
    title: done ? 'Nothing to pay.' : 'One plan.', second: done ? 'Round closed.' : 'Three approvals.',
    sub: zero ? 'All positions are zero after reconciliation.' : `Plan: ${COMPANY.A} pays ${COMPANY.B} ${view.plan ? tazUsd(view.plan[4][3] ?? '0') : ''}.`,
    soft: hash ? <>Plan hash <Hash value={hash} /></> : undefined,
    actions: !mine && view.status === 'review' && (
      <>
        <button className="primary" disabled={!allOk} onClick={() => decide('approve')}>Approve plan</button>
        <button className="danger" onClick={() => decide('reject')}>Reject</button>
      </>
    ),
    aside: (
      <>
        <ApprovalRing approved={approved} rejected={rejected} />
        <div className="tabs">
          <button className={tab === 'checks' ? 'active' : ''} onClick={() => setTab('checks')}>Local checks</button>
          <button className={tab === 'coordinator' ? 'active' : ''} onClick={() => setTab('coordinator')}>What the coordinator sees</button>
          <button className={tab === 'tamper' ? 'active' : ''} onClick={() => setTab('tamper')}>Tamper test</button>
        </div>
        {tab === 'checks' && (
          <>
            {view.plan && <Positions tone="mint" title="Plan positions" positions={Object.fromEntries(view.plan[3].map((r) => [r[0], r[2]])) as Record<Party, string>} />}
            <Panel title="Checked in this browser" right={allOk ? <span className="ok">all pass</span> : <span className="bad">blocked</span>}>
              <div className="rows">
                {checks.map((c) => <div className="row" key={c.label}><span className={c.ok ? 'ok' : 'bad'}>{c.ok ? 'ok' : 'x'}</span><span>{c.label}</span><span /></div>)}
                {PARTIES.map((p) => <div className="row" key={p}><span className="k">{p}</span><span>Key fingerprint, compare out of band</span><span className="num">{view.members[p].fingerprint?.slice(0, 16)}</span></div>)}
              </div>
            </Panel>
          </>
        )}
        {tab === 'coordinator' && <Panel title="GET /rounds/:id/coordinator" right="raw"><Json value={coord} /></Panel>}
        {tab === 'tamper' && (
          <Panel title="Local copy of the signed plan" right={approved.length === 3 ? 'edit any digit' : 'needs 3/3'}>
            <textarea value={copy} onChange={(e) => { setCopy(e.target.value); setTamper(null); }} spellCheck={false} />
            <div className="frame-actions">
              <button disabled={approved.length < 3} onClick={verifyCopy}>Verify this copy</button>
              <button className="ghost" onClick={() => { setCopy(JSON.stringify(view.plan, null, 1)); setTamper(null); }}>Restore signed plan</button>
            </div>
            {tamper && <div className={`matched ${tamper.ok ? '' : 'bad'}`}>{tamper.text}</div>}
          </Panel>
        )}
      </>
    ),
  };
}

function useSettlement(view: RoundView) {
  const [out, setOut] = useState<{ memo: string; uri: string; qr: string } | { error: string } | null>(null);
  useEffect(() => {
    const plan = view.plan;
    if (!plan || plan[4].length === 0) return;
    const keys = Object.fromEntries(PARTIES.map((p) => [p, view.members[p].publicKey])) as Record<Party, string>;
    const sigs = Object.fromEntries(PARTIES.map((p) => [p, view.approvals[p]?.signature ?? null]));
    // Every field of the request comes from the plan, after all three signatures verify here.
    approvedMemo(plan, sigs, keys).then(async (memo) => {
      const uri = paymentUri(plan[4][2]!, plan[4][3]!, memo!);
      setOut({ memo: memo!, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 360, errorCorrectionLevel: 'M' }) });
    }, (e) => setOut({ error: errText(e) }));
  }, [view.plan, view.approvals, view.members]);
  return out;
}

// 05 Settlement: A gets the ZIP-321 request; the app never sends funds itself.
function Settlement({ local, view, role, update, refresh, setError }: Ctx): FrameContent {
  // In the business workspace the payer may note its own wallet in Settings; shown so the payment leaves the right one.
  const payFrom = local.invoiceSource === 'business demo selection' && role === 'A'
    ? (() => { try { return (JSON.parse(localStorage.getItem('znetting:business-demo:v1') ?? 'null')?.wallets?.['000000000001'] as string | undefined) ?? ''; } catch { return ''; } })()
    : '';
  const s = useSettlement(view);
  const [txid, setTxid] = useState('');
  const plan = view.plan!;
  const units = plan[4][3] ?? '0';
  useEffect(() => {
    if (role === 'A' && s && 'uri' in s && local.issuedRequest !== s.uri) update({ ...local, issuedRequest: s.uri });
  }, [s, role, local, update]);
  const record = async () => {
    try {
      await api.payment(view.roundId, local.membership.invite, txid.trim().toLowerCase());
      setError(null);
      await refresh();
    } catch (e) { setError(errText(e)); }
  };
  const awaiting = view.status === 'awaiting_recipient';
  const graph = <Network layout="line" nodes={['A', 'B']} edges={[{ from: 'A', to: 'B', tag: taz(units), detail: 'One shielded transfer, memo carries the plan hash' }]} caption={awaiting ? `Broadcast recorded, TXID ${view.payment!.txid.slice(0, 12)}...` : 'Waiting for the payer'} />;

  if (role !== 'A') {
    return {
      tone: awaiting ? 'mint' : 'amber', title: `${taz(units)} TAZ`, second: awaiting ? 'Sent. Check the wallet.' : 'Approved by all three.',
      sub: role === 'B' ? 'Look for one incoming shielded payment with this memo.' : 'Cargo nets to zero and makes no transfer.',
      soft: role === 'B' && s && 'memo' in s ? s.memo : undefined,
      aside: graph,
    };
  }
  if (!s) return { tone: 'amber', title: 'Verifying', second: 'three signatures.', aside: graph };
  if ('error' in s) return { tone: 'coral', title: 'Request', second: 'withheld.', sub: `Signatures did not verify: ${s.error}`, aside: graph };
  return {
    tone: awaiting ? 'mint' : 'amber',
    title: `${taz(units)} TAZ`, second: awaiting ? 'Awaiting recipient.' : 'One shielded transfer.',
    sub: awaiting ? 'Do not send again. Supply confirms in its wallet.' : 'Scan or copy into your testnet wallet. Check address, amount, memo and fee there.',
    soft: awaiting ? `TXID ${view.payment!.txid}` : 'This app never holds funds or signs a transaction.',
    aside: (
      <>
        {graph}
        <Panel title="ZIP-321 payment request" right={view.mode === 'simulation' ? <span className="warn">simulation address</span> : 'testnet'}>
          <div className="settle">
            <img className="qr" src={s.qr} alt="QR code of the payment request" />
            <dl className="kv">
              {payFrom && <><dt>Pay from</dt><dd className="mono">{payFrom}</dd></>}
              <dt>Network</dt><dd>{view.network}</dd>
              <dt>Address</dt><dd className="mono">{plan[4][2]} <Copy text={plan[4][2]!} /></dd>
              <dt>Amount</dt><dd className="mono">{formatUnits(units)} TAZ <Copy text={formatUnits(units)} /> <span className="usd">≈ {usd(units)}</span></dd>
              <dt>Memo</dt><dd className="mono">{s.memo} <Copy text={s.memo} /></dd>
              <dt>URI</dt><dd><Copy text={s.uri} label="Copy URI" /></dd>
            </dl>
          </div>
        </Panel>
        {!awaiting && (
          <Panel title="After your wallet broadcasts" right="records only">
            <label className="field">TXID from your wallet<input value={txid} onChange={(e) => setTxid(e.target.value)} placeholder="64 hex characters" /></label>
            <div className="frame-actions"><button className="primary" disabled={!isHex64(txid.trim().toLowerCase())} onClick={record}>Record broadcast</button></div>
            <p className="hint">The format check only confirms the shape of the TXID, not the payment.</p>
          </Panel>
        )}
      </>
    ),
  };
}

// 06 Receipt: B compares its wallet with the plan and signs; everyone can export and verify.
function Receipt({ local, view, role, refresh, setError }: Ctx): FrameContent {
  const plan = view.plan!;
  const s = useSettlement(view);
  const empty = { receiver: '', amount: '', memo: '', txid: '', confirmations: '', shielded: true };
  const [f, setF] = useState(empty);
  const [mismatch, setMismatch] = useState<string[] | null>(null);
  const [verified, setVerified] = useState<Awaited<ReturnType<typeof verifyRecord>> | null>(null);
  const keys = useMemo(() => Object.fromEntries(PARTIES.map((p) => [p, view.members[p].publicKey])) as Record<Party, string>, [view.members]);
  const sigs = useMemo(() => Object.fromEntries(PARTIES.map((p) => [p, view.approvals[p]?.signature ?? null])), [view.approvals]);
  const fields: ReceivedFields | null = useMemo(() => {
    try {
      return { network: NETWORK, shielded: f.shielded, receiver: f.receiver.trim(), memo: f.memo.trim(), units: parseAmount(f.amount.trim()), txid: f.txid.trim().toLowerCase(), confirmations: Number(f.confirmations) };
    } catch { return null; }
  }, [f]);
  useEffect(() => {
    if (!fields || !view.payment) return setMismatch(null);
    receiptMismatches(plan, sigs, keys, view.payment.txid, fields).then(setMismatch, () => setMismatch(null));
  }, [fields, plan, sigs, keys, view.payment]);

  const method = view.mode === 'simulation' ? 'simulation' : 'recipient_confirmed';
  const sign = async () => {
    if (!fields) return;
    try {
      const signature = await signMessage(local.keyPair.privateKey, receivedMessage({ network: view.network, roundId: view.roundId, planHash: view.planHash!, txid: fields.txid, units: fields.units, memo: fields.memo, method }));
      await api.receipt(view.roundId, local.membership.invite, { fields, method, signature });
      setError(null);
      await refresh();
    } catch (e) { setError(errText(e)); }
  };
  const download = async () => {
    const rec = await api.exportRecord(view.roundId, local.membership.invite);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json' }));
    a.download = `z-netting-${view.roundId}.json`;
    a.click();
  };
  const verifyFile = async (file: File | undefined) => {
    if (!file) return;
    try { setVerified(await verifyRecord(JSON.parse(await file.text()) as SettlementRecord)); } catch (e) { setVerified({ ok: false, problems: [errText(e)], fingerprints: {} as Record<Party, string> }); }
  };

  const confirmed = view.status === 'recipient_confirmed';
  const review = view.status === 'needs_review';
  const expected = { receiver: plan[4][2] ?? '', amount: formatUnits(plan[4][3] ?? '0'), memo: s && 'memo' in s ? s.memo : '', txid: view.payment?.txid ?? '', confirmations: '1 or more' };
  const fillSim = () => setF({ receiver: expected.receiver, amount: expected.amount, memo: expected.memo, txid: expected.txid, confirmations: '1', shielded: true });

  const exportPanel = confirmed && (
    <Panel title="Settlement record" right="participants only">
      <div className="frame-actions" style={{ marginTop: 4 }}>
        <button onClick={download}>Export JSON</button>
        <label className="button">Verify a record<input type="file" accept="application/json,.json" hidden onChange={(e) => verifyFile(e.target.files?.[0])} /></label>
      </div>
      {verified && (
        <div>
          <div className={`matched ${verified.ok ? '' : 'bad'}`}>{verified.ok ? 'Internally consistent' : `Rejected: ${verified.problems.join('; ')}`}</div>
          {verified.ok && (
            <div className="rows">
              {PARTIES.map((p) => (
                <div className="row" key={p}><span className="k">{p}</span><span>Key in file {view.members[p].fingerprint === verified.fingerprints[p] ? 'matches this round' : 'differs from this round'}</span><span className="num">{verified.fingerprints[p]?.slice(0, 12)}</span></div>
              ))}
            </div>
          )}
          <p className="hint">Keys in the file are self-presented. Compare fingerprints with a trusted source before relying on it elsewhere.</p>
        </div>
      )}
    </Panel>
  );

  if (confirmed) {
    return {
      tone: 'mint', title: `${taz(plan[4][3] ?? '0')} TAZ`, second: view.mode === 'simulation' ? 'Simulated receipt.' : 'Recipient confirmed.',
      sub: view.mode === 'simulation' ? 'Simulation: no payment was made.' : `${COMPANY.B} matched amount, memo and TXID in its own wallet and signed.`,
      soft: 'This is the recipient\'s signed confirmation, not an independent chain verification.',
      aside: (
        <>
          <Network layout="line" nodes={['A', 'B']} edges={[{ from: 'A', to: 'B', tag: taz(plan[4][3] ?? '0') }]} caption={`TXID ${view.payment?.txid.slice(0, 16)}... / method ${view.receipt?.method}`} />
          {exportPanel}
        </>
      ),
    };
  }
  if (role !== 'B') {
    return {
      tone: review ? 'coral' : 'amber', title: review ? 'Needs' : 'Waiting for', second: review ? 'review.' : 'Supply.',
      sub: review ? `Supply reported a mismatch: ${view.reason}.` : 'Supply checks the incoming payment in its wallet.',
      soft: review ? 'Do not pay again automatically. Compare both wallet histories.' : undefined,
      aside: <Network layout="line" nodes={['A', 'B']} edges={[{ from: 'A', to: 'B', tag: taz(plan[4][3] ?? '0') }]} caption="Awaiting recipient" />,
    };
  }
  const rows: [string, keyof typeof expected, string][] = [['Receiver', 'receiver', 'receiver'], ['Amount, TAZ', 'amount', 'amount'], ['Memo', 'memo', 'memo'], ['TXID', 'txid', 'txid'], ['Confirmations', 'confirmations', 'confirmations']];
  return {
    tone: review || (mismatch && mismatch.length) ? 'coral' : mismatch && !mismatch.length ? 'mint' : 'amber',
    title: 'Match the wallet.', second: review ? 'Needs review.' : 'Then sign.',
    sub: 'Paste what your wallet shows for the incoming payment.', soft: 'Leave fields empty rather than guessing.',
    actions: (
      <>
        <button className="primary" disabled={!fields || mismatch === null} onClick={sign}>{mismatch && mismatch.length ? 'Sign as mismatch' : 'Sign receipt'}</button>
        {view.mode === 'simulation' && <button onClick={fillSim}>Fill simulated values</button>}
      </>
    ),
    aside: (
      <Panel title="Wallet vs plan" right={view.mode === 'simulation' ? <span className="warn">simulation</span> : 'manual check'}>
        <table className="compare">
          <thead><tr><th>Field</th><th>From your wallet</th><th>Check</th></tr></thead>
          <tbody>
            {rows.map(([label, key, field]) => (
              <tr key={key}>
                <td>{label}<div className="hint mono">{String(expected[key]).slice(0, 30)}{String(expected[key]).length > 30 ? '...' : ''}</div></td>
                <td><input value={f[key as keyof typeof f] as string} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></td>
                <td className={mismatch?.includes(field === 'amount' ? 'amount' : field) ? 'bad' : mismatch ? 'ok' : 'warn'}>{mismatch ? (mismatch.includes(field) ? 'differs' : 'match') : '...'}</td>
              </tr>
            ))}
            <tr><td>Shielded</td><td><label className="check-line"><input type="checkbox" checked={f.shielded} onChange={(e) => setF({ ...f, shielded: e.target.checked })} />Received to shielded pool</label></td><td className={mismatch?.includes('shielded') ? 'bad' : 'ok'}>{mismatch?.includes('shielded') ? 'differs' : 'match'}</td></tr>
          </tbody>
        </table>
      </Panel>
    ),
  };
}

const STEP_VIEWS = [Ledger, EarlierPayments, PositionStep, SignedPlan, Settlement, Receipt].map(asStep);
