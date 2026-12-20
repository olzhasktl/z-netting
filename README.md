# Z-Netting

Private reconciliation before multilateral netting, settled with one shielded Zcash testnet payment.

Zcash Build Weekend Kazakhstan, 20 December 2026. Category: Payments, Finance & Commerce.

## Team

- Olzhas ([@olzhasktl](https://github.com/olzhasktl)): product, protocol, implementation, demo.

## Project Description

Three companies owe each other in a cycle. Their spreadsheets say Builder owes Supply 0.010 TAZ net. That figure is out of date: Builder already paid 0.004 TAZ as a shielded Zcash payment, and the accounting export does not show it yet. Paying the spreadsheet figure would overpay Supply by 0.004 TAZ.

Z-Netting fixes that before any money moves:

1. **Local ledger.** Each company loads only its own invoices, in its own browser. The file never leaves the device.
2. **Wallet reconciliation.** Builder and Supply each record the earlier payment from their own wallet. The memo `ZN2:P:<token>` links the payment to one invoice. Balances are always recomputed from the original file plus unique payments, so the same payment can never be subtracted twice.
3. **Signed net positions.** Each company sends the coordinator one signed number: its net position. If only one side recorded the earlier payment, the positions do not sum to zero and settlement is blocked.
4. **One plan, three approvals.** The coordinator builds a plan from the three positions. Every browser recomputes the plan hash, checks its own position, the roster of keys and B's address, then signs. Changing one digit of a signed plan breaks every signature.
5. **One shielded transfer.** After 3/3 approvals, Builder gets a ZIP-321 payment request (QR code and copyable fields) for 0.006 TAZ to Supply, with memo `ZN2:S:<plan hash>`. Builder's own wallet signs and sends it; the app never holds funds.
6. **Receipt.** Supply compares the incoming payment in its wallet with the plan (address, amount, memo, TXID, confirmations) and signs a receipt. Participants can export the settlement record and verify it locally.

| | A Builder | B Supply | C Cargo |
|---|---:|---:|---:|
| Invoices only | -0.010 | +0.010 | 0 |
| Supply recorded the 0.004 advance, Builder did not | -0.010 | +0.006 | 0 (blocked: unbalanced) |
| Both recorded the same 0.004 | -0.006 | +0.006 | 0 |

Invoices total 0.280 TAZ; 0.004 was paid earlier; 0.270 is netted; 0.006 remains to transfer. That is 97.83% less transfer volume than the open balance, fees not included. All amounts are testnet TAZ; there are no exchange rates.

### Who sees what

- **A company** sees its own invoices and the shared plan (three net positions, B's address, the amount). With three participants, someone can sometimes infer others' amounts from the plan.
- **The coordinator** sees app keys, net positions, the plan, signatures, the settlement TXID and Supply's receipt. It never receives invoices, invoice tokens, counterparties or the earlier payment. The plan screen shows its raw API response under "What the coordinator sees". It listens on loopback only.
- **A chain observer** sees that a shielded transaction happened. Address, amount and memo stay encrypted. Network-level anonymity is not claimed.

## Zcash Integration

- **Shielded memos as references.** `ZN2:P:<32 hex token>` ties an earlier payment to one invoice, and `ZN2:S:<64 hex plan hash>` ties the settlement to the exact plan all three companies signed. Only the sender and recipient can read either memo.
- **ZIP-321 payment request.** `zcash:<address>?amount=0.00600000&memo=<base64url without padding>`, built only from the approved plan and only after all three approval signatures verify in the payer's browser. The QR code and every field can also be copied by hand.
- **Testnet only.** Rounds are bound to `testnet` in every signed message. The settlement address must equal B's address configured before the demo; a look-alike prefix is not accepted.
- **Wallet signs, app records.** The app never sees a seed, spending key or viewing key, and never broadcasts. It records the TXID the payer types in, and Supply's signed confirmation of what its wallet shows.

## Installation

Requirements: Node.js 22.13 or newer (it uses the built-in `node:sqlite`, so there is no native module to compile) and npm.

```bash
git clone https://github.com/olzhasktl/z-netting.git
cd z-netting
npm ci
```

For a testnet round, put B's shielded testnet address, checked in B's wallet, into `.env`:

```bash
cp .env.example .env
# ZN_B_ADDRESS=utest1...
```

Without it, only Simulation rounds are available.

## Running the Project

```bash
npm run build
npm start          # http://127.0.0.1:8787
```

Development mode, in two terminals: `npm run dev:server` and `npm run dev:client` (Vite on http://127.0.0.1:5173, proxying `/api`).

1. Open the start page for the jury walkthrough (synthetic example; arrow keys move between scenes), then **Start a round**.
2. Choose **Start testnet round** or **Start simulation**, then **Show invite links**.
3. Open each invite in its own browser context, so that each company has its own key storage. The links use `localhost` for A, `127.0.0.1` for B (a different origin), and a private window for C. If several companies share one browser, the app shows a permanent **Single-device demo** label.
4. A and B record the earlier payment (Simulation offers a labelled synthetic one). Each company signs its position; then all three approve the plan.
5. A pays with its own wallet from the QR code and records the TXID. B matches the incoming payment and signs the receipt.

## Testing

```bash
npm test
```

37 Vitest checks, all passing at the latest commit:

- **Netting:** partial payment reconciliation, one-sided records (UNBALANCED), duplicate, pending, unknown-invoice, wrong-network and overpaid payments, UNSUPPORTED_DIRECTION, and a one-atomic-unit discrepancy.
- **Signatures:** a missing approval, a stale plan, a tampered amount or address, a foreign key, and position signatures covering role, amount and address.
- **Receipt and payment request:** receipt field mismatches, and a ZIP-321 round trip.
- **CSV:** duplicate rows, negative amounts, foreign and self invoices.
- **Coordinator API (end to end):**
  - the main path to Recipient confirmed;
  - positions hidden until all three arrive;
  - payment blocked at 2 of 3 approvals, and the round blocked by one rejection;
  - only B's configured address accepted;
  - wrong invite and key reuse refused;
  - Needs review, then a corrected receipt, then no double count;
  - one TXID cannot settle two rounds;
  - a zero plan closes without payment;
  - the round survives a server restart;
  - the coordinator view contains no invoice data;
  - an exported record verifies locally and fails after one field is changed.

The browser flow was also run end to end in Simulation mode: three companies, the advance, positions, 3/3 approvals, the tamper test, the QR request, the TXID and the receipt.

## Project Limitations

- **The receipt is a manual check.** Supply confirms what its own wallet shows. The app does not verify the chain independently and never shows "Wallet verified".
- **The scope is fixed.** One payment, A pays B, C at zero, three companies. Any other direction is refused as UNSUPPORTED_DIRECTION, not rerouted.
- **Keys are app keys, not legal identities.** Browsers use the public keys the coordinator returns; the plan screen shows each fingerprint so participants can compare them out of band. The exported record proves internal consistency only; compare key fingerprints with a trusted source before relying on it elsewhere.
- **The coordinator is trusted.** It is honest-but-curious, local, and has no authentication beyond per-round invite secrets. The system does not prove that debts are real, prevent collusion or create a legal netting act. There is no MPC and no custom zero-knowledge protocol.
- **Earlier payments are entered by hand.** They are typed from each wallet, one relevant output per transaction.
- **Simulation mode moves no funds.** It is permanently labelled as such.

## AI usage, materials and licenses

- **AI assistance.** The code and this README were written with substantial help from Claude Code (Anthropic). The netting rules were ported from an offline reference prototype prepared before the build, and the visual design follows the project's concept trailer. The test results above come from runs during the build.
- **Libraries.** Fastify, Zod, React, Vite, Vitest, qrcode (MIT); Inter and JetBrains Mono fonts via Fontsource (SIL Open Font License 1.1).
- **License.** MIT, see [LICENSE](LICENSE).
