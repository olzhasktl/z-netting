import { useEffect, useState, type ReactNode } from 'react';
import { parseInvoiceCsv } from '../ledger/csv';
import { PARTIES, scenarioPositions, type Invoice, type Party } from '../../../shared/netting.js';
import { generateIdentity, positionMessage, signMessage } from '../../../shared/protocol.js';
import { FIXTURE_CSV, SIMULATED_ADVANCE } from '../fixtures';
import { ApprovalRing, Network, type EdgeSpec } from '../Network';
import { Frame, ModeFlag, Panel, Positions, Shell, taz, type Tone } from '../ui';

// Jury walkthrough built only from the synthetic example. In a real round nobody holds
// this whole graph: each company sees only its own two invoices.
const invoices: Invoice[] = [];
for (const p of PARTIES) for (const inv of parseInvoiceCsv(p, FIXTURE_CSV[p])) if (!invoices.some((i) => i.invoiceId === inv.invoiceId)) invoices.push(inv);

const before = scenarioPositions(invoices, {});
const oneSided = scenarioPositions(invoices, { B: [SIMULATED_ADVANCE] });
const both = scenarioPositions(invoices, { A: [SIMULATED_ADVANCE], B: [SIMULATED_ADVANCE] });
const total = invoices.reduce((s, i) => s + BigInt(i.units), 0n);
const prior = BigInt(SIMULATED_ADVANCE.units);
const open = total - prior;
const transfer = BigInt(both.B);
const pct = (num: bigint, den: bigint) => (Number((num * 10000n) / den) / 100).toFixed(2);
const token = SIMULATED_ADVANCE.memo.slice(6);

const cycleEdges = (netted: boolean): EdgeSpec[] => invoices.map((inv) => {
  const remaining = inv.invoiceId === 'INV-01' && netted;
  return {
    from: inv.from, to: inv.to,
    tag: remaining ? taz(before.B) : taz(inv.units),
    detail: remaining
      ? `${inv.invoiceId}: 0.090 netted, ${taz(before.B)} TAZ still due before reconciliation`
      : `${inv.invoiceId}: ${inv.from} owes ${inv.to} ${taz(inv.units)} TAZ${netted ? ', fully netted' : ''}`,
    state: netted && !remaining ? 'faded' : 'live',
  };
});

function PrivacySplit() {
  const [body, setBody] = useState<object | null>(null);
  useEffect(() => {
    // A real signed request, built the same way the Builder's browser builds it.
    (async () => {
      const k = await generateIdentity();
      const msg = { network: 'testnet', roundId: 'synthetic', role: 'A' as Party, position: both.A, address: '' };
      setBody({ position: msg.position, address: msg.address, signature: await signMessage(k.privateKey, positionMessage(msg)) });
    })();
  }, []);
  const mine = invoices.filter((i) => i.from === 'A' || i.to === 'A');
  return (
    <div className="split">
      <Panel title="Stays in Builder's browser" right={<span className="lock">local</span>}>
        <ul className="local-list">
          {mine.map((i) => (
            <li key={i.invoiceId}><span>{i.invoiceId} {i.from === 'A' ? `to ${i.to}` : `from ${i.from}`}</span><span className="num">{taz(i.units)}</span></li>
          ))}
          <li><span>Invoice token</span><span className="num">{token.slice(0, 8)}...</span></li>
          <li><span>Earlier payment</span><span className="num">{taz(SIMULATED_ADVANCE.units)}</span></li>
          <li><span>Advance TXID</span><span className="num">{SIMULATED_ADVANCE.txid.slice(0, 8)}...</span></li>
        </ul>
      </Panel>
      <Panel title="Sent to the coordinator" right={<span className="accent">POST /positions</span>}>
        <pre className="json">{body ? JSON.stringify(body, null, 2) : 'signing...'}</pre>
        <p className="hint">One signed number. No invoice ids, tokens or payment history.</p>
      </Panel>
    </div>
  );
}

function ApprovalSequence() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => (x < 3 ? x + 1 : x)), 700);
    return () => clearInterval(t);
  }, []);
  return <ApprovalRing approved={(['A', 'B', 'C'] as Party[]).slice(0, n)} />;
}

interface Scene { tone: Tone; label: string; title: ReactNode; second: ReactNode; sub: ReactNode; soft: ReactNode; aside: ReactNode; actions?: ReactNode }

export function Scenario({ onStart }: { onStart: () => void }) {
  const [i, setI] = useState(0);
  const [netted, setNetted] = useState(false);

  const scenes: Scene[] = [
    {
      tone: 'amber', label: 'The ledger', title: 'A circle', second: 'of debt.',
      sub: 'Each company owes the next.', soft: `${taz((3n * 9000000n).toString())} TAZ of ${taz(total.toString())} cancels out.`,
      aside: <Network edges={cycleEdges(netted)} caption="Hover an edge to see the invoice" />,
      actions: <button onClick={() => setNetted((v) => !v)}>{netted ? 'Show invoices' : 'Net the cycle'}</button>,
    },
    {
      tone: 'amber', label: 'Earlier payment', title: `${taz(prior.toString())} TAZ`, second: 'already paid.',
      sub: 'Supply finds a shielded payment.', soft: 'Its memo matches the invoice. The spreadsheet does not know yet.',
      aside: (
        <Panel title={<>Supply <span className="sep">/</span> local wallet</>}>
          <div className="big-amount">+{taz(prior.toString())}<span className="unit">TAZ</span></div>
          <div className="label">Shielded memo</div>
          <div className="memo">ZN2:P:{token.slice(0, 4)}...{token.slice(-4)}</div>
          <div className="matched">Matched to INV-01</div>
        </Panel>
      ),
    },
    {
      tone: 'coral', label: 'Balance check', title: 'Settlement', second: 'blocked.',
      sub: 'Only Supply recorded the payment.', soft: 'The positions do not balance, so nothing can be signed.',
      aside: <Positions positions={oneSided} tone="coral" />,
    },
    {
      tone: 'mint', label: 'Local reconciliation', title: 'Same payment.', second: 'Both ledgers.',
      sub: 'Builder matches its outgoing payment.', soft: 'Invoice details stay local.',
      aside: <Positions positions={both} tone="mint" />,
    },
    {
      tone: 'mint', label: 'Privacy', title: 'Invoices stay.', second: 'Positions travel.',
      sub: 'The coordinator gets one signed net position per company.', soft: 'Who owes whom, and the earlier payment, never leave the browser.',
      aside: <PrivacySplit />,
    },
    {
      tone: 'mint', label: 'Signed plan', title: 'One plan.', second: 'Three approvals.',
      sub: 'Each company checks the amount and address', soft: 'and signs the same settlement plan hash.',
      aside: <ApprovalSequence />,
    },
    {
      tone: 'mint', label: 'Final settlement', title: `${taz(transfer.toString())} TAZ`, second: 'One shielded transfer.',
      sub: `${taz(prior.toString())} TAZ of overpayment avoided.`,
      soft: `Transfer volume down ${pct(open - transfer, open)}% against the open balance. Fees not included.`,
      aside: <Network layout="line" nodes={['A', 'B']} edges={[{ from: 'A', to: 'B', tag: taz(transfer.toString()) }]} caption="Memo carries the signed plan hash" />,
      actions: <button className="primary" onClick={onStart}>Start a round</button>,
    },
  ];

  const s = scenes[i];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (e.key === 'ArrowRight') setI((x) => Math.min(scenes.length - 1, x + 1));
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scenes.length]);

  const nav = (
    <>
      <button className="ghost" disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
      {i < scenes.length - 1 && <button onClick={() => setI(i + 1)}>Next</button>}
    </>
  );
  return (
    <Shell tone={s.tone} progress={(i + 1) / scenes.length} count={`${String(i + 1).padStart(2, '0')} / ${String(scenes.length).padStart(2, '0')}`}
      meta={<><ModeFlag mode="scenario" /><span className="sep">/</span><span>Amounts in testnet TAZ</span></>}>
      <Frame key={i} center step={String(i + 1).padStart(2, '0')} label={s.label} title={s.title} second={s.second} sub={s.sub} soft={s.soft}
        actions={<>{s.actions}{nav}</>} aside={s.aside} />
    </Shell>
  );
}
