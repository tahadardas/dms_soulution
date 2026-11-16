export interface LedgerLine {
    entry_id: string;
    date: string;
    entry_description: string;
    line_description?: string | null;
    source_type?: string | null;
    source_id?: string | null;
    debit: number;
    credit: number;
    running_balance: number;
}

export interface LedgerReport {
    account: {
        id: number;
        code: string;
        name: string;
        type: string;
    };
    openingBalance: number;
    closingBalance: number;
    totalDebit: number;
    totalCredit: number;
    items: LedgerLine[];
}

export interface TrialBalanceRow {
    id: number;
    code: string;
    name: string;
    type: string;
    opening_debit?: number;
    opening_credit?: number;
    period_debit?: number;
    period_credit?: number;
    total_debit: number;
    total_credit: number;
    net_balance: number;
    debit_balance: number;
    credit_balance: number;
    normal_side: 'DEBIT' | 'CREDIT';
    signed_balance: number;
}

export interface TrialBalanceReport {
    items: TrialBalanceRow[];
    totals: {
        total_debit: number;
        total_credit: number;
        debit_balance: number;
        credit_balance: number;
        signed_balance: number;
        net_balance: number;
        opening_debit?: number;
        opening_credit?: number;
        period_debit?: number;
        period_credit?: number;
    };
}

export interface StatementLine {
    accountId: number;
    accountCode: string;
    accountName: string;
    amount: number;
    percentageOfRevenue?: number;
}

export interface StatementGroup {
    key: string;
    title: string;
    total: number;
    percentageOfRevenue?: number;
    lines: StatementLine[];
}

export interface IncomeStatementReport {
    period: {
        startDate?: string | null;
        endDate?: string | null;
    };
    branchId?: number | null;
    operatingRevenue: StatementGroup;
    otherRevenue: StatementGroup;
    totalRevenue: number;

    costOfGoodsSold: StatementGroup;
    grossProfit: number;
    grossProfitMargin: number;

    operatingExpenses: StatementGroup[];
    totalOperatingExpenses: number;

    operatingProfit: number;
    operatingProfitMargin: number;

    otherExpenses: StatementGroup;
    totalOtherExpenses: number;

    netProfit: number;
    netProfitMargin: number;
}

export interface BalanceSheetReport {
    asOfDate: string;
    branchId?: number | null;
    assets: {
        currentAssets: StatementGroup;
        fixedAssets: StatementGroup;
        totalAssets: number;
    };
    liabilities: {
        currentLiabilities: StatementGroup;
        longTermLiabilities: StatementGroup;
        totalLiabilities: number;
    };
    equity: {
        capitalAndReserves: StatementGroup;
        partnersDrawings: StatementGroup;
        currentPeriodEarnings: {
            title: string;
            amount: number;
            revenueTotal: number;
            expenseTotal: number;
        };
        totalEquity: number;
    };
    totalLiabilitiesAndEquity: number;
    isBalanced: boolean;
    difference: number;
}
