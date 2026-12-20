import { useState } from 'react';
import type { Party } from '../../shared/netting.js';
import { COMPANY } from './ui';

// The debt network from the trailer. One component draws the invoice cycle, the
// netted state and the single settlement edge, so switching views animates in place.
export interface EdgeSpec {
  from: Party;
  to: Party;
  tag: string;
  detail?: string;
  state?: 'live' | 'faded' | 'hot';
}

const R = 30;
const TRI: Record<Party, [number, number]> = { A: [230, 70], B: [82, 300], C: [378, 300] };
const LINE: Record<Party, [number, number]> = { A: [90, 120], B: [370, 120], C: [230, 120] };

function geometry(pos: Record<Party, [number, number]>, from: Party, to: Party) {
  const [x1, y1] = pos[from];
  const [x2, y2] = pos[to];
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const s = [x1 + ux * (R + 4), y1 + uy * (R + 4)];
  const e = [x2 - ux * (R + 6), y2 - uy * (R + 6)];
  return { d: `M${s[0]},${s[1]} L${e[0]},${e[1]}`, mid: [(x1 + x2) / 2, (y1 + y2) / 2] };
}

export function Network({ edges, layout = 'triangle', nodes = ['A', 'B', 'C'], caption }: {
  edges: EdgeSpec[];
  layout?: 'triangle' | 'line';
  nodes?: Party[];
  caption?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const pos = layout === 'triangle' ? TRI : LINE;
  const box = layout === 'triangle' ? '0 0 460 360' : '0 0 460 200';
  const shown = hover !== null ? edges[hover]?.detail : caption;
  return (
    <div>
      <svg viewBox={box} className="graph" role="img" aria-label={edges.map((e) => `${e.from} to ${e.to} ${e.tag}`).join(', ')}>
        <defs>
          <marker id="zn-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
            <path d="M1,1 L9,5 L1,9" fill="none" stroke="var(--accent)" strokeWidth="1.4" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const g = geometry(pos, e.from, e.to);
          const state = hover === i ? 'hot' : (e.state ?? 'live');
          const w = Math.max(56, e.tag.length * 8 + 18);
          return (
            <g key={`${e.from}${e.to}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}>
              <path d={g.d} className={`edge ${state === 'faded' ? 'faded' : state === 'hot' ? 'hot' : ''}`} markerEnd={state === 'faded' ? undefined : 'url(#zn-arrow)'} />
              <path d={g.d} className="hit" />
              {state !== 'faded' && (
                <circle r="3.2" className="dot">
                  <animateMotion dur={layout === 'line' ? '1.8s' : '2.6s'} begin={`-${i * 0.7}s`} repeatCount="indefinite" path={g.d} />
                </circle>
              )}
              <g className={`edge-tag ${state === 'faded' ? 'faded' : ''}`} transform={`translate(${g.mid[0]},${g.mid[1]})`}>
                <rect x={-w / 2} y={-13} width={w} height={26} rx={4} />
                <text>{e.tag}</text>
              </g>
            </g>
          );
        })}
        {nodes.map((p) => (
          <g className="node" key={p} transform={`translate(${pos[p][0]},${pos[p][1]})`}>
            <circle className="ring" r={R} />
            <text className="letter">{p}</text>
            <text className="name" y={p === 'A' && layout === 'triangle' ? -R - 12 : R + 20}>{COMPANY[p].toUpperCase()}</text>
          </g>
        ))}
      </svg>
      <div className="graph-caption">{shown ?? ''}</div>
    </div>
  );
}

// Signed-plan view: three companies around the approval count.
export function ApprovalRing({ approved, rejected }: { approved: Party[]; rejected?: Party[] }) {
  const P: Record<Party, [number, number]> = { A: [230, 62], C: [118, 250], B: [342, 250] };
  const C: [number, number] = [230, 178];
  return (
    <svg viewBox="0 0 460 330" className="graph" role="img" aria-label={`${approved.length} of 3 approvals`}>
      {(['A', 'B', 'C'] as Party[]).map((p) => <line key={p} className="spoke" x1={C[0]} y1={C[1]} x2={P[p][0]} y2={P[p][1]} />)}
      <g className="center" transform={`translate(${C[0]},${C[1]})`}>
        <circle r={44} />
        <text>{approved.length} / 3</text>
      </g>
      {(['A', 'B', 'C'] as Party[]).map((p) => {
        const ok = approved.includes(p);
        const no = rejected?.includes(p);
        return (
          <g className="node" key={p} transform={`translate(${P[p][0]},${P[p][1]})`} style={{ ['--accent' as string]: ok ? 'var(--mint)' : no ? 'var(--coral)' : 'var(--dim)' }}>
            <circle className="ring" r={38} style={{ strokeWidth: ok ? 2.4 : 1.4 }} />
            <text className="letter">{p}</text>
            {ok && (
              <g className="check" transform="translate(27,27)">
                <circle r={10} />
                <path d="M-4.5,0 L-1.2,3.4 L4.8,-3.6" />
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}
