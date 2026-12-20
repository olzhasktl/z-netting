import { useEffect, useState } from 'react';
import { PARTIES, type Party } from '../../../shared/netting.js';
import { api, STATUS_LABEL, type RoundView } from '../api';
import { ApprovalRing } from '../Network';
import { COMPANY, Copy, ErrorLine, errText, Frame, Json, ModeFlag, Panel, Shell } from '../ui';

type Invites = Record<Party, string>;

// Separate origins give each company its own IndexedDB on one machine:
// localhost and 127.0.0.1 are different origins, and a private window is a third context.
function inviteUrl(role: Party, roundId: string, invite: string) {
  const port = location.port ? `:${location.port}` : '';
  const host = role === 'B' ? '127.0.0.1' : 'localhost';
  return `${location.protocol}//${host}${port}/#/join/${roundId}/${encodeURIComponent(invite)}`;
}
const CONTEXT: Record<Party, string> = { A: 'normal window', B: 'second origin', C: 'private window' };

export function Coordinator({ roundId }: { roundId?: string }) {
  const [config, setConfig] = useState<Awaited<ReturnType<typeof api.config>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<RoundView | null>(null);
  const [reveal, setReveal] = useState(false);
  const invites: Invites | null = roundId ? JSON.parse(localStorage.getItem(`coord:${roundId}`) ?? 'null') : null;

  useEffect(() => { api.config().then(setConfig, (e) => setError(errText(e))); }, []);
  useEffect(() => {
    if (!roundId) return;
    let live = true;
    const tick = () => api.coordinator(roundId).then((v) => live && setView(v), (e) => live && setError(errText(e)));
    tick();
    const t = setInterval(tick, 2000);
    return () => { live = false; clearInterval(t); };
  }, [roundId]);

  async function create(mode: 'simulation' | 'testnet') {
    setError(null);
    try {
      const r = await api.createRound(mode);
      localStorage.setItem(`coord:${r.roundId}`, JSON.stringify(r.invites));
      location.hash = `#/coordinator/${r.roundId}`;
    } catch (e) { setError(errText(e)); }
  }

  if (!roundId) {
    return (
      <Shell tone="amber" progress={0.08} count="Coordinator" meta={<span>Coordinator / loopback only</span>}>
        <Frame step="00" label="New round" title="Three companies." second="One round."
          sub="The coordinator issues one invite per company." soft="It will only ever see net positions, keys, the plan and signatures."
          actions={
            <>
              <button className="primary" disabled={!config?.testnetAvailable} onClick={() => create('testnet')}>Start testnet round</button>
              <button onClick={() => create('simulation')}>Start simulation</button>
            </>
          }
          aside={
            <Panel title="Settlement network" right="testnet">
              <dl className="kv">
                <dt>B address</dt>
                <dd className="mono">{config?.testnetBAddress ?? 'Not configured: set ZN_B_ADDRESS in .env to enable testnet rounds'}</dd>
                <dt>Simulation</dt>
                <dd>Synthetic payment data, permanently labelled. No wallet, no funds.</dd>
              </dl>
              <ErrorLine error={error} />
            </Panel>
          } />
      </Shell>
    );
  }

  const approved = view ? PARTIES.filter((p) => view.approvals[p]?.decision === 'approve') : [];
  const rejected = view ? PARTIES.filter((p) => view.approvals[p]?.decision === 'reject') : [];
  const tone = !view ? 'amber' : ['rejected', 'needs_review'].includes(view.status) ? 'coral' : ['recipient_confirmed', 'closed_without_payment', 'approved', 'awaiting_recipient'].includes(view.status) ? 'mint' : 'amber';
  return (
    <Shell tone={tone} progress={0.5} count={view ? STATUS_LABEL[view.status] : '...'}
      meta={<>{view && <ModeFlag mode={view.mode} />}<span className="sep">/</span><span>Round {roundId.slice(0, 8)}</span></>}>
      <Frame step="00" label="Coordinator view" title="What the" second="coordinator sees."
        sub="This is the live stored state of the round." soft="No invoices, tokens or earlier payments exist here."
        actions={<button onClick={() => setReveal((r) => !r)}>{reveal ? 'Hide invite links' : 'Show invite links'}</button>}
        aside={
          <>
            {invites && reveal && (
              <Panel title="Invites" right="send outside the app">
                <div className="invites">
                  {PARTIES.map((p) => {
                    const url = inviteUrl(p, roundId, invites[p]);
                    return (
                      <div className="invite" key={p}>
                        <span className="who">{p}</span>
                        <div>
                          <div>{COMPANY[p]} <span className="pill">{CONTEXT[p]}</span> {view?.members[p]?.joined && <span className="pill ok">joined</span>}</div>
                          <a href={url} target="_blank" rel="noreferrer">{url.slice(0, 64)}...</a>
                        </div>
                        <Copy text={url} />
                      </div>
                    );
                  })}
                </div>
              </Panel>
            )}
            {view && view.status !== 'collecting' && <ApprovalRing approved={approved} rejected={rejected} />}
            <Panel title="GET /rounds/:id/coordinator" right={view ? STATUS_LABEL[view.status] : ''}>
              <Json value={view} />
            </Panel>
            <ErrorLine error={error} />
          </>
        } />
    </Shell>
  );
}
