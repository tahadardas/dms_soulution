const sales = require('./playwright.sales.config.js');

/** Invoice save, posting and navigation contract against an isolated seeded API. */
module.exports = { ...sales, testMatch: 'playwright_financial_contract.spec.js' };
