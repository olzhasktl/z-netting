import { useEffect, useState } from 'react';
import type { Party } from '../../shared/netting.js';
import { Coordinator } from './pages/Coordinator';
import { Join, Participant } from './pages/Participant';
import { Scenario } from './pages/Scenario';

const useHash = () => {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
};

export function App() {
  const [page, a, b] = useHash();
  if (page === 'coordinator') return <Coordinator key={a ?? 'new'} roundId={a} />;
  if (page === 'join' && a && b) return <Join roundId={a} invite={b} />;
  if (page === 'round' && a && ['A', 'B', 'C'].includes(b)) return <Participant key={a + b} roundId={a} role={b as Party} />;
  return <Scenario onStart={() => { location.hash = '#/coordinator'; }} />;
}
