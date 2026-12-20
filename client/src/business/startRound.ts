// Hand a selected opportunity to the existing round flow (Simulation or testnet). The workspace writes each
// company's profile itself (the selected documents at their original amounts plus that
// company's own payment records) so the participant pages never fall back to fixtures.
import { toRoundInputs, type DiscoveryPayment, type Opportunity } from '../../../shared/discovery.js';
import { PARTIES } from '../../../shared/netting.js';
import { api } from '../api';
import { createLocal } from '../identity/store';
import { DIRECTORY } from './demoData';
import { TOKENS } from './samples';
import type { SettleMode, StartedRound } from './state';

export async function startApprovals(opp: Opportunity, payments: Record<string, DiscoveryPayment[]>, mode: SettleMode = 'simulation'): Promise<StartedRound> {
  if (mode === 'testnet' && opp.companies.some((c) => (payments[c] ?? []).some((p) => p.source === 'simulation'))) {
    throw new Error('A simulated payment cannot enter a testnet round. Remove it and record the real wallet payment.');
  }
  const inputs = toRoundInputs(opp, DIRECTORY, TOKENS, payments);
  const round = await api.createRound(mode);
  const source = mode === 'testnet' ? 'manual' as const : 'simulation' as const;
  for (const role of PARTIES) {
    const records = inputs[role].observations.map((o) => ({ ...o, source }));
    const local = await createLocal({ roundId: round.roundId, role, invite: round.invites[role] }, inputs[role].invoices, 'business demo selection', records);
    await api.join(round.roundId, round.invites[role], local.publicKey);
  }
  return {
    oppId: opp.id, inputsVersion: opp.inputsVersion, roundId: round.roundId, invites: round.invites,
    createdAt: new Date().toISOString(), status: 'collecting', applied: false,
    keys: opp.edges.map((e) => e.obligation.key), positions: opp.positions, mode,
  };
}
