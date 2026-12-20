// Synthetic closed group for the business demo. Names and BINs are invented; a BIN or a
// name never proves the right to sign. Only A, B and C take part in settlement rounds.
import type { Claim, Company } from '../../../shared/discovery.js';
import type { Invoice } from '../../../shared/netting.js';

export const AS_OF = '2026-12-20';

export const DIRECTORY: Company[] = [
  { bin: '000000000001', name: 'Astana Construction', role: 'A', status: 'demo_company' },
  { bin: '000000000002', name: 'KazBeton', role: 'B', status: 'demo_company' },
  { bin: '000000000003', name: 'TransLogistics', role: 'C', status: 'demo_company' },
  { bin: '000000000004', name: 'Almaty Steel', role: null, status: 'joined' },
  { bin: '000000000005', name: 'City Development', role: null, status: 'invitation_pending' },
];

export const companyName = (bin: string) => DIRECTORY.find((c) => c.bin === bin)?.name ?? bin;

// Fixed answer of a fourth counterparty, to show a dispute. It is not a signer.
export const ALMATY_RESPONSE: Claim = {
  owner: '000000000004', debtor: '000000000001', creditor: '000000000004', documentNo: 'INV-04',
  documentDate: '2026-12-11', asOf: AS_OF, currency: 'TAZ', units: '2200000', line: 0,
  counterpartyName: 'Astana Construction', synthetic: true,
};

// Memo tokens agreed per document come from the existing v2 fixtures, so the advance
// memo ZN2:P:<token> links to INV-01 exactly as in the settlement protocol.
export function tokensFrom(invoices: Invoice[]): Record<string, string> {
  return Object.fromEntries(invoices.map((i) => [i.invoiceId, i.token]));
}
