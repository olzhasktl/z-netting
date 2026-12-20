import a from '../../fixtures/A.csv?raw';
import b from '../../fixtures/B.csv?raw';
import c from '../../fixtures/C.csv?raw';
import type { Observation, Party } from '../../shared/netting.js';

export const FIXTURE_CSV: Record<Party, string> = { A: a, B: b, C: c };

// The synthetic advance used by Simulation and by the jury scenario. A real run
// replaces it with what A and B read from their own wallets.
export const SIMULATED_ADVANCE: Observation = {
  network: 'testnet', shielded: true, confirmations: 2, recipient: 'B',
  txid: 'a'.repeat(64), memo: 'ZN2:P:b3ccf605eaed66cfc36cb0cdcf394509', units: '400000',
};
