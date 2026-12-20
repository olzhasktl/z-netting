// Hand a selected opportunity to the existing Simulation flow. The workspace writes each
// company's profile itself (the selected documents at their original amounts plus that
// company's own payment records) so the participant pages never fall back to fixtures.
import { toRoundInputs, type DiscoveryPayment, type Opportunity } from '../../../shared/discovery.js';
import { PARTIES } from '../../../shared/netting.js';
import { api } from '../api';
import { createLocal } from '../identity/store';
import { DIRECTORY } from './demoData';
import { TOKENS } from './samples';
import type { StartedRound } from './state';

export async function startApprovals(opp: Opportunity, payments: Record<string, DiscoveryPayment[]>): Promise<StartedRound> {
  const inputs = toRoundInputs(opp, DIRECTORY, TOKENS, payments);
  const round = await api.createRound('simulation');
  for (const role of PARTIES) {
    const records = inputs[role].observations.map((o) => ({ ...o, source: 'simulation' as const }));
    const local = await createLocal({ roundId: round.roundId, role, invite: round.invites[role] }, inputs[role].invoices, 'business demo selection', records);
    await api.join(round.roundId, round.invites[role], local.publicKey);
  }
  return {
    oppId: opp.id, inputsVersion: opp.inputsVersion, roundId: round.roundId, invites: round.invites,
    createdAt: new Date().toISOString(), status: 'collecting', applied: false,
    keys: opp.edges.map((e) => e.obligation.key), positions: opp.positions,
  };
}
