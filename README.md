# Z-Netting

Private reconciliation before multilateral netting, settled with one shielded Zcash testnet payment.

**In short**

- **Problem.** Companies in a group owe each other in a cycle and pay every invoice in full. An earlier payment that the accounting export does not show yet gets paid twice.
- **What it does.** Each company checks its own ledger and wallet locally and sends only one signed net balance. All three sign one netting act, and the remainder is paid with one shielded Zcash payment whose memo carries the hash of the signed plan.
- **Result in the demo.** Three open invoices worth ≈ $165.60 (0.276 TAZ) are cleared with one payment of ≈ $3.60 (0.006 TAZ): 97.83% less money moved. TAZ is test ZEC; dollars use a reference rate of $600 per ZEC.
- **Proof on testnet.** The advance [`d0594569...`](https://testnet.zecblock.com/tx/d0594569d357f1846a7ac42d62365f30dfe72ea84fac418658d90df4daf0c481) and the settlement [`baf143df...`](https://testnet.zecblock.com/tx/baf143df683357634889d5fdcca06240bb590f7381c715d85ca3384be55b655b) were sent from Zingo testnet wallets and settled through this app; see [Testnet run](#testnet-run-20-december-2026).
- **Privacy.** The coordinator receives three signed net balances, not invoices, company IDs or earlier payments; on chain, amounts and memos are shielded.

![Dashboard of Astana Construction: open payables and receivables, the netting proposal, and the savings card showing about $165.60 in three payments replaced by one payment of about $3.60](docs/dashboard.png)

**Run it:** `git clone https://github.com/olzhasktl/z-netting.git && cd z-netting && npm ci && npm run build && npm start`, then open http://127.0.0.1:8787. Without wallets configured, the workspace runs in a clearly labelled Simulation; for testnet, see [Installation](#installation).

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

Invoices total 0.280 TAZ; 0.004 was paid earlier; 0.270 is netted; 0.006 remains to transfer. That is 97.83% less transfer volume than the open balance, fees not included. All amounts are testnet TAZ; the dollar figures in the app are display only, at a reference rate.

### Business workspace

The app opens on an accounting workspace for a synthetic group of five companies, laid out like the tools an accountant already uses: a left menu (Dashboard, Documents, Payments, Netting, Settings), the company switcher in the top bar, and demo-only controls folded into a **Demo controls** panel at the bottom of the menu. Astana Construction is the default view; all three group members start with their sample ledgers loaded. The workspace answers one question: which invoices can we clear without paying twice?

TAZ is test ZEC and has no market price. Next to TAZ amounts the workspace shows a dollar equivalent at a reference rate of $600 per ZEC, which can be changed in **Settings**. It is display only: signed balances, the netting act, memos and the payment itself stay in TAZ.

1. **Import.** Upload a CSV export of open payables and receivables (comma or semicolon, UTF-8 with or without BOM, English or Russian headers). A preview shows rows, counterparties, totals and errors by line before anything is saved. A file with any invalid row is not imported.
2. **Match.** Each document is compared with the counterparty's own row for the same document number. Statuses: Matched, Disputed (amounts differ, or an earlier payment is recorded on one side only), Pending (the counterparty has joined but not uploaded its ledger), Not connected (the counterparty has not joined), Excluded and Settled. Payments link to a document only through their memo token, never by amount.
3. **Discover.** Matched documents that form a cycle become a netting proposal: for Astana Construction, 0.090 TAZ can be offset and 0.006 TAZ is left to pay. The dashboard compares the group's payments without and with netting. Until every wallet is checked, the figure is labelled an estimate, and the Netting page says which companies still have to check their wallets.
4. **Approve and settle.** **Send for signature** turns the proposal into a netting act, shown as a checklist (balances signed, act approved, payment sent, receipt confirmed) with the next action for each company. Under the hood it is an ordinary round (the same signed protocol as below) with three app keys in this browser. It is a real testnet round whenever the server has B's address (`ZN_B_ADDRESS`); only a copy without wallets falls back to a clearly labelled Simulation. When the round reaches Recipient confirmed, the workspace exports the settlement record, verifies every signature locally, and only then marks the selected documents Settled. Astana Construction is left with 0.024 TAZ payable (Almaty Steel, disputed) and 0.016 TAZ receivable (City Development, not connected).

The original three-company walkthrough and the manual round screens stay available under **Advanced / open existing round** (`#/walkthrough`).

### Who sees what

- **A company** sees its own invoices and the shared plan (three net positions, B's address, the amount). With three participants, someone can sometimes infer others' amounts from the plan.
- **The coordinator** sees app keys, net positions, the plan, signatures, the settlement TXID and Supply's receipt. It never receives invoices, invoice tokens, counterparties or the earlier payment. The plan screen shows its raw API response under "What the coordinator sees". It listens on loopback only.
- **The business workspace** keeps every imported ledger in this browser's localStorage. Only the three signed net positions, as in a manual round, reach the coordinator; no BIN, document number, ledger row or earlier payment is sent. The Netting page shows the exact positions-only payload under "Privacy / what leaves this company". For the demo one browser holds all three synthetic ledgers so a presenter can switch roles; in a real group each company would see only its own rows.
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

**Business demo without wallets (Simulation fallback, about three minutes).** Used only when `ZN_B_ADDRESS` is not set; the top bar then reads "Simulation: wallets not configured".

1. Open http://127.0.0.1:8787. All three group members already have their sample ledgers. To show the import step, use **Start with empty ledger** in Demo controls, then Documents, **Load sample for Astana Construction** (or upload `fixtures/business/A-Astana-Construction.csv`) and **Confirm import**.
2. Dashboard shows payables 0.124, receivables 0.106, and a 0.090 TAZ estimate.
3. Switch the company in the top bar to KazBeton. On Payments, tick "This payment is not reflected in the ledger I imported", apply the simulated 0.004 TAZ advance for INV-01 and mark the wallet checked. Back as Astana Construction, INV-01 is now Disputed and there is no proposal: only one side recorded the payment. Do the same for Astana Construction, then mark TransLogistics' wallet checked. Payables are now 0.120 and the proposal reads 0.090 offset, 0.006 left to pay.
4. Netting, then **Send for signature**. The netting act lists the next step with one link per company; open each, sign the balance, then approve the act. As Astana Construction record a 64-hex TXID not used before on this server (one TXID can settle only one round, so retakes need a new one); as KazBeton sign the simulated receipt.
5. Back in the workspace, INV-01 and INV-03 are Settled and the settlement record can be downloaded. **Reset demo data** in Demo controls restores the starting state.

**Business demo on testnet (real shielded payment):**

Requires `ZN_B_ADDRESS` in `.env` (B's wallet address) and two testnet wallets: A pays, B receives.

1. With `ZN_B_ADDRESS` set, the workspace runs on testnet only; there is no Simulation switch and no simulated advance. In **Settings**, paste wallet B's receiving address to check it against the configured one, and optionally note the wallet Astana Construction pays from (it is shown next to the payment request).
2. From wallet A, send 0.004 TAZ to B's address with memo `ZN2:P:b3ccf605eaed66cfc36cb0cdcf394509` (the INV-01 token) and wait for at least one confirmation.
3. As KazBeton and then as Astana Construction, record that payment on Payments: choose the document (its memo is filled in from the ledger token) and copy the TXID and confirmations from the wallet; the amount defaults to 0.004 and can be edited. The recipient is taken from the document. Mark the wallets checked, including TransLogistics'.
4. Send for signature as before. As Astana Construction, pay the 0.006 TAZ request from wallet A and record the TXID; as KazBeton, type what wallet B shows for the incoming payment and sign the receipt.
5. The workspace verifies the signed record (mode testnet) and closes INV-01 and INV-03, with a link to the settlement TXID. Do not use **Reset demo data** while a testnet round is open: its invites exist only in this browser.

**Manual round (testnet or simulation):**

1. Open **Advanced / open existing round** for the jury walkthrough (synthetic example; arrow keys move between scenes), then **Start a round**.
2. Choose **Start testnet round** or **Start simulation**, then **Show invite links**.
3. Open each invite in its own browser context, so that each company has its own key storage. The links use `localhost` for A, `127.0.0.1` for B (a different origin), and a private window for C. If several companies share one browser, the app shows a permanent **Single-device demo** label.
4. A and B record the earlier payment (Simulation offers a labelled synthetic one). Each company signs its position; then all three approve the plan.
5. A pays with its own wallet from the QR code and records the TXID. B matches the incoming payment and signs the receipt.

## Testnet run (20 December 2026)

The business scenario was settled on Zcash testnet from the workspace, with two Zingo PC wallets (A pays, B receives):

| Step | TXID |
|---|---|
| Earlier advance, 0.004 TAZ A to B, memo `ZN2:P:b3ccf605eaed66cfc36cb0cdcf394509` (INV-01) | [`d0594569...0c481`](https://testnet.zecblock.com/tx/d0594569d357f1846a7ac42d62365f30dfe72ea84fac418658d90df4daf0c481) |
| Settlement, 0.006 TAZ A to B, memo `ZN2:S:5b7187fb7c0081eb81f12876947cce091cada6a90a2097053eed39d8ec940f02` (the signed plan hash) | [`baf143df...5b655b`](https://testnet.zecblock.com/tx/baf143df683357634889d5fdcca06240bb590f7381c715d85ca3384be55b655b) |

Round `rNC_p-DMlHR-ihwX`: positions A -0.006, B +0.006, C 0; 3/3 approvals; B matched address, amount, memo and TXID in its wallet (1 confirmation) and signed the receipt; the workspace verified the exported record and closed INV-01 and INV-03. Amounts, addresses and memos are encrypted on chain, so the explorer shows only that the transactions exist.

## Testing

```bash
npm test
```

54 Vitest checks, all passing at the latest commit. `npm run typecheck` and `npm run build` are also clean.

- **Business discovery (17, `tests/discovery.test.ts`):** CSV import with BOM, semicolons, quotes and CRLF; errors reported by line for wrong owner, date, currency, a negative amount and a lost leading zero; Matched, Disputed, Pending and Not connected statuses; a one-sided amount change as a dispute; the control figures 0.124/0.106, then 0.120, then 0.024/0.016 after settlement; one triangle with 0.090 per company and a 0.006 transfer; 0.016 left when INV-01 is 0.110 on both sides; a zero transfer with a 0.010 advance; a duplicate TXID applied once; estimate-only before wallet checks; a two-transfer cycle shown as preview only; and round inputs whose signed positions equal the opportunity.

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

The browser flow was also run end to end in Simulation mode: three companies, the advance, positions, 3/3 approvals, the tamper test, the QR request, the TXID and the receipt. The business demo was run end to end with a scripted Chromium session from an empty workspace to Settled, checking every control figure above, that none of the 40 API requests carried ledger data, and that the page logged no errors. The workspace testnet path was dry-run the same way against a scratch server with placeholder TXIDs, since the coordinator never reads the chain: wrong memo tokens and zero confirmations are refused, the round is created in testnet mode with B's configured address, and documents close only after the testnet record verifies.

## Project Limitations

- **The receipt is a manual check.** Supply confirms what its own wallet shows. The app does not verify the chain independently and never shows "Wallet verified".
- **The scope is fixed.** One payment, A pays B, C at zero, three companies. Any other direction is refused as UNSUPPORTED_DIRECTION, not rerouted.
- **Keys are app keys, not legal identities.** Browsers use the public keys the coordinator returns; the plan screen shows each fingerprint so participants can compare them out of band. The exported record proves internal consistency only; compare key fingerprints with a trusted source before relying on it elsewhere.
- **The coordinator is trusted.** It is honest-but-curious, local, and has no authentication beyond per-round invite secrets. The system does not prove that debts are real, prevent collusion or create a legal netting act. There is no MPC and no custom zero-knowledge protocol.
- **Earlier payments are entered by hand.** They are typed from each wallet, one relevant output per transaction.
- **Simulation mode moves no funds.** It is permanently labelled as such.
- **The business workspace is a single-device demo.** All three synthetic ledgers and the three app keys live in one browser. Testnet rounds started from it move real testnet TAZ, but the receipt is still the recipient's manual confirmation. A real deployment would give each company its own device and send invites across organisations.
- **The business workspace is not accounting.** Nothing is posted to 1C or any ledger, and no debt is legally discharged. Wallet checks and the Almaty Steel counterpart response are synthetic toggles, and City Development never joins.
- **Discovery is limited to the protocol's scope.** It finds three-company cycles, one document per edge, and marks an opportunity executable only when the result is one transfer A to B with C at zero (or no transfer). Other shapes are shown as preview only.
- **Not built in this version:** XLSX import, a column-mapping dropdown, manual row entry, an accountant's statement export, KZT analysis-only import, several documents per edge, and an encrypted package for moving round data between browsers.

## AI usage, materials and licenses

- **AI assistance.** The code and this README were written with substantial help from Claude Code (Anthropic), including the business workspace, import parser, claim matching and cycle discovery. The netting rules were ported from an offline reference prototype prepared before the build, and the visual design follows the project's concept trailer. The test results above come from runs during the build.
- **Test data.** Every company, BIN (000000000001 to 000000000005), document and amount is synthetic. The business ledgers are in `fixtures/business/`; the walkthrough invoices are in `fixtures/A.csv`, `B.csv` and `C.csv`. No real company details are used.
- **Libraries.** Fastify, Zod, React, Vite, Vitest, qrcode (MIT); Inter and JetBrains Mono fonts via Fontsource (SIL Open Font License 1.1).
- **License.** MIT, see [LICENSE](LICENSE).
