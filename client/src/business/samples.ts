import a from '../../../fixtures/business/A-Astana-Construction.csv?raw';
import b from '../../../fixtures/business/B-KazBeton.csv?raw';
import c from '../../../fixtures/business/C-TransLogistics.csv?raw';
import { PARTIES } from '../../../shared/netting.js';
import { FIXTURE_CSV } from '../fixtures';
import { parseInvoiceCsv } from '../ledger/csv';
import { tokensFrom } from './demoData';

export const SAMPLE_CSV: Record<string, { file: string; text: string }> = {
  '000000000001': { file: 'A-Astana-Construction.csv', text: a },
  '000000000002': { file: 'B-KazBeton.csv', text: b },
  '000000000003': { file: 'C-TransLogistics.csv', text: c },
};

export const TOKENS = tokensFrom(PARTIES.flatMap((p) => parseInvoiceCsv(p, FIXTURE_CSV[p])));
