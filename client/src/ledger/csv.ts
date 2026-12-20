// Reads a company's own invoice file in the browser. The file never leaves the device;
// only the resulting net position is sent to the coordinator.
import { checkInvoices, ensure, isParty, type Invoice, type Party } from '../../../shared/netting.js';

const HEADER = 'invoice_id,debtor,creditor,amount_atomic,token';

export function parseInvoiceCsv(me: Party, text: string): Invoice[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  ensure(lines[0] === HEADER, 'BAD_HEADER', lines[0]);
  const invoices = lines.slice(1).map((line, i): Invoice => {
    const cells = line.split(',');
    ensure(cells.length === 5, 'BAD_ROW', `line ${i + 2}`);
    ensure(cells.every((c) => c.length > 0), 'EMPTY_FIELD', `line ${i + 2}`);
    const [invoiceId, from, to, units, token] = cells;
    ensure(isParty(from) && isParty(to), 'UNKNOWN_PARTY', `line ${i + 2}`);
    return { invoiceId, from: from as Party, to: to as Party, units, token };
  });
  checkInvoices(me, invoices);
  return invoices;
}
