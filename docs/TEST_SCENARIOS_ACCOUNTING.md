# Accounting Test Scenarios

تمت تغطية السيناريوهات التالية في `apps/api/tests`:

| Area | Scenario | Test File |
| --- | --- | --- |
| API contract | Invoice routes require existing service methods | `invoice-routes-contract.test.js` |
| Sales invoice | Post AR, revenue, VAT, discount, COGS, inventory | `salesInvoice.test.js` |
| Sales invoice | Partial and full payments | `salesInvoice.test.js` |
| Purchase invoice | No tax | `purchaseInvoice.test.js` |
| Purchase invoice | With tax | `purchaseInvoice.test.js` |
| Purchase invoice | With discount | `purchaseInvoice.test.js` |
| Purchase invoice | With landed cost | `purchaseInvoice.test.js` |
| Purchase invoice | Discount + tax + landed cost | `purchaseInvoice.test.js` |
| POS | Cash sale journal and inventory | `pos-flow.test.js` |
| POS | Card does not increase expected cash | `pos-flow.test.js` |
| POS | Transfer and credit journals are balanced | `pos-flow.test.js` |
| POS delivery | Pending delivery collected in collection session only | `pos-flow.test.js` |
| POS delivery | Recognize-on-order policy clears receivable at collection | `pos-flow.test.js` |
| POS delivery | Non-cash collection posts to Bank | `pos-flow.test.js` |
| POS close | Cash in/out and refunds affect expected cash correctly | `pos-flow.test.js`, `posSession.test.js` |
| POS return | Prevents over-return and reverses COGS/inventory | `pos-flow.test.js` |
| Inventory | Negative stock blocked by default | `inventory-stock.test.js` |
| Accounting | Trial balance stays balanced | `accounting.test.js`, `pos-flow.test.js` |

Required verification command:

```text
npm run test --workspace=@dms/api
```

Current result: 61 passing tests.
