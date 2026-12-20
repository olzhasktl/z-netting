import { useState, type ReactNode } from 'react';
import { formatUnits } from '../../shared/zip321.js';

export type Tone = 'amber' | 'coral' | 'mint';

// Exact amounts in TAZ with trailing zeros trimmed to at least three decimals.
export function taz(units: string): string {
  const neg = units.startsWith('-');
  const [i, f] = formatUnits(neg ? units.slice(1) : units).split('.');
  const frac = f.replace(/0+$/, '').padEnd(3, '0');
  return `${neg ? '-' : ''}${i}.${frac}`;
}
export const signedTaz = (units: string) => (units.startsWith('-') || units === '0' ? taz(units) : `+${taz(units)}`);

export function Logo() {
  return (
    <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
      <path d="M11 1.5 L20.5 18.5 H1.5 Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M11 9 L15 16 H7 Z" fill="currentColor" opacity="0.35" />
    </svg>
  );
}

export function Shell({ tone, meta, progress, count, children }: {
  tone: Tone; meta: ReactNode; progress: number; count: string; children: ReactNode;
}) {
  return (
    <div className={`shell tone-${tone}`}>
      <header className="topbar">
        <a className="brand" href="#/"><Logo />Z-Netting</a>
        <div className="meta">{meta}</div>
      </header>
      <main>{children}</main>
      <footer className="footer">
        <div className="progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
        <div className="footer-row">
          <span>Zcash Build Weekend <span className="sep">/</span> Kazakhstan</span>
          <span className="count">{count}</span>
        </div>
      </footer>
    </div>
  );
}

// Permanent labels: Simulation never pretends to be a real payment.
export function ModeFlag({ mode }: { mode: 'simulation' | 'testnet' | 'scenario' }) {
  if (mode === 'testnet') return <span className="flag-net">Testnet TAZ / manual wallet check</span>;
  if (mode === 'simulation') return <span className="flag-sim">Simulation / no wallet, no funds</span>;
  return <span className="flag-sim">Synthetic example</span>;
}

export function Frame({ step, label, title, second, sub, soft, actions, aside, center }: {
  step: string; label: string; title: ReactNode; second?: ReactNode; sub?: ReactNode; soft?: ReactNode;
  actions?: ReactNode; aside: ReactNode; center?: boolean;
}) {
  return (
    <div className={`frame enter${center ? ' frame-center' : ''}`} key={step + label}>
      <div className="frame-copy">
        <div className="eyebrow"><span>{step}</span><span className="sep">/</span><span>{label}</span></div>
        <h1 className="headline">{title}{second && <span className="second">{second}</span>}</h1>
        {sub && <p className="sub">{sub}{soft && <span className="soft">{soft}</span>}</p>}
        {actions && <div className="frame-actions">{actions}</div>}
      </div>
      <div className="frame-aside">{aside}</div>
    </div>
  );
}

export function Panel({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-head"><span>{title}</span>{right && <span>{right}</span>}</div>
      {children}
    </section>
  );
}

export function Copy({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="small" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); })}>
      {done ? 'Copied' : (label ?? 'Copy')}
    </button>
  );
}

export function Hash({ value }: { value: string }) {
  return (
    <span className="hash">
      <code className="mono">{value.slice(0, 10)}...{value.slice(-6)}</code> <Copy text={value} />
    </span>
  );
}

export const Json = ({ value }: { value: unknown }) => <pre className="json">{JSON.stringify(value, null, 2)}</pre>;

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error">{error}</p> : null;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const COMPANY: Record<'A' | 'B' | 'C', string> = { A: 'Builder', B: 'Supply', C: 'Cargo' };
const WALKTHROUGH_NAMES = { A: 'Builder', B: 'Supply', C: 'Cargo' };
const BUSINESS_NAMES = { A: 'Astana Construction', B: 'KazBeton', C: 'TransLogistics' };
// Rounds started from the business workspace show the synthetic company names; the jury
// walkthrough keeps its short names. Set before rendering the page that reads COMPANY.
export function applyCompanyNames(business: boolean) {
  Object.assign(COMPANY, business ? BUSINESS_NAMES : WALKTHROUGH_NAMES);
}

export function Positions({ positions, tone, title = 'Net position', right = 'TAZ' }: {
  positions: Record<'A' | 'B' | 'C', string | undefined>; tone: Tone; title?: string; right?: string;
}) {
  const known = Object.values(positions).every((v) => v !== undefined);
  const diff = known ? Object.values(positions).reduce((s, v) => s + BigInt(v!), 0n) : null;
  const abs = diff === null ? null : (diff < 0n ? -diff : diff).toString();
  return (
    <Panel title={title} right={right}>
      <div className="rows">
        {(['A', 'B', 'C'] as const).map((p) => {
          const v = positions[p];
          return (
            <div className="row" key={p}>
              <span className="k">{p}</span>
              <span>{COMPANY[p]}</span>
              <span className={`num ${v === undefined ? 'warn' : v.startsWith('-') ? (tone === 'mint' ? 'ok' : 'neg') : 'pos'}`}>
                {v === undefined ? 'waiting' : signedTaz(v)}
              </span>
            </div>
          );
        })}
      </div>
      <div className="difference">
        <span>Difference</span>
        <span className={`num ${diff === null ? 'warn' : diff === 0n ? 'ok' : 'bad'}`}>{abs === null ? '...' : taz(abs)}</span>
      </div>
    </Panel>
  );
}
