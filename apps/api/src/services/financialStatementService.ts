import { Database as DatabaseType } from 'better-sqlite3';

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

export interface IncomeStatementResult {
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

export interface BalanceSheetResult {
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

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function buildDateFilter(column: string, rawDate: string | undefined, bound: 'start' | 'end', params: any[]): string {
    if (!rawDate) return '';
    const trimmed = String(rawDate).trim();
    if (!trimmed) return '';
    if (DATE_ONLY_REGEX.test(trimmed)) {
        params.push(trimmed);
        return bound === 'start'
            ? `AND substr(${column}, 1, 10) >= ?`
            : `AND substr(${column}, 1, 10) <= ?`;
    }
    params.push(trimmed);
    return bound === 'start'
        ? `AND datetime(${column}) >= datetime(?)`
        : `AND datetime(${column}) <= datetime(?)`;
}

const BASE_DEBIT_EXPR = `
    CASE
        WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_debit, 0)
        WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
             AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.debit, 0)
        ELSE COALESCE(jl.base_debit, 0)
    END
`;

const BASE_CREDIT_EXPR = `
    CASE
        WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_credit, 0)
        WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
             AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.credit, 0)
        ELSE COALESCE(jl.base_credit, 0)
    END
`;

export class FinancialStatementService {
    private db: DatabaseType;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    getIncomeStatement(filters: { startDate?: string; endDate?: string; branchId?: number } = {}): IncomeStatementResult {
        const params: any[] = [];
        const startClause = buildDateFilter('je.date', filters.startDate, 'start', params);
        const endClause = buildDateFilter('je.date', filters.endDate, 'end', params);
        const branchClause = filters.branchId !== undefined ? 'AND je.branch_id = ?' : '';
        if (filters.branchId !== undefined) {
            params.push(filters.branchId);
        }

        const rows = this.db.prepare(`
            WITH eligible_lines AS (
                SELECT
                    jl.account_id,
                    ${BASE_DEBIT_EXPR} AS base_debit,
                    ${BASE_CREDIT_EXPR} AS base_credit
                FROM journal_lines jl
                INNER JOIN journal_entries je
                    ON je.id = jl.entry_id
                WHERE je.posted = 1
                ${startClause}
                ${endClause}
                ${branchClause}
            )
            SELECT
                a.id as account_id,
                a.code as account_code,
                a.name as account_name,
                a.type as account_type,
                a.parent_id,
                COALESCE(SUM(el.base_debit), 0) as total_debit,
                COALESCE(SUM(el.base_credit), 0) as total_credit
            FROM accounts a
            LEFT JOIN eligible_lines el
                ON el.account_id = a.id
            WHERE a.type IN ('REVENUE', 'EXPENSE')
            GROUP BY a.id
            HAVING a.is_active = 1 OR COUNT(el.account_id) > 0
            ORDER BY a.code ASC
        `).all(...params) as Array<{
            account_id: number;
            account_code: string;
            account_name: string;
            account_type: string;
            parent_id: number | null;
            total_debit: number;
            total_credit: number;
        }>;

        const operatingRevLines: StatementLine[] = [];
        const otherRevLines: StatementLine[] = [];
        const cogsLines: StatementLine[] = [];

        const opExpGroupsMap: Record<string, { title: string; lines: StatementLine[] }> = {
            labor: { title: 'أجور ومرتبات العاملين والمطبخ', lines: [] },
            rent_utilities: { title: 'إيجارات ومرافق وخدمات عامة', lines: [] },
            marketing_delivery: { title: 'تسويق وإعلانات وعمولات توصيل', lines: [] },
            maintenance: { title: 'صيانة ومستهلكات تشغيلية', lines: [] },
            admin: { title: 'مصروفات إدارية وعمومية', lines: [] },
            depreciation: { title: 'استهلاكات وإطفاء أصول', lines: [] },
            general_operating: { title: 'مصروفات تشغيلية متنوعة', lines: [] }
        };

        const otherExpLines: StatementLine[] = [];

        for (const row of rows) {
            const debit = Number(row.total_debit) || 0;
            const credit = Number(row.total_credit) || 0;

            if (row.account_type === 'REVENUE') {
                const amount = credit - debit;
                if (Math.abs(amount) > 0.0001) {
                    const line: StatementLine = {
                        accountId: row.account_id,
                        accountCode: row.account_code,
                        accountName: row.account_name,
                        amount
                    };
                    if (row.account_code.startsWith('41')) {
                        operatingRevLines.push(line);
                    } else {
                        otherRevLines.push(line);
                    }
                }
            } else if (row.account_type === 'EXPENSE') {
                const amount = debit - credit;
                if (Math.abs(amount) > 0.0001) {
                    const line: StatementLine = {
                        accountId: row.account_id,
                        accountCode: row.account_code,
                        accountName: row.account_name,
                        amount
                    };
                    if (row.account_code.startsWith('51')) {
                        cogsLines.push(line);
                    } else if (row.account_code.startsWith('52')) {
                        opExpGroupsMap.labor.lines.push(line);
                    } else if (row.account_code.startsWith('53')) {
                        opExpGroupsMap.rent_utilities.lines.push(line);
                    } else if (row.account_code.startsWith('54')) {
                        opExpGroupsMap.marketing_delivery.lines.push(line);
                    } else if (row.account_code.startsWith('55')) {
                        opExpGroupsMap.maintenance.lines.push(line);
                    } else if (row.account_code.startsWith('56')) {
                        opExpGroupsMap.admin.lines.push(line);
                    } else if (row.account_code.startsWith('57')) {
                        opExpGroupsMap.depreciation.lines.push(line);
                    } else if (row.account_code.startsWith('58') || row.account_code.startsWith('59')) {
                        otherExpLines.push(line);
                    } else {
                        opExpGroupsMap.general_operating.lines.push(line);
                    }
                }
            }
        }

        const sumLines = (lines: StatementLine[]) => lines.reduce((sum, l) => sum + l.amount, 0);

        const opRevTotal = sumLines(operatingRevLines);
        const otherRevTotal = sumLines(otherRevLines);
        const totalRevenue = opRevTotal + otherRevTotal;

        const calcPercent = (val: number) => totalRevenue > 0 ? (val / totalRevenue) * 100 : 0;

        operatingRevLines.forEach(l => { l.percentageOfRevenue = calcPercent(l.amount); });
        otherRevLines.forEach(l => { l.percentageOfRevenue = calcPercent(l.amount); });
        cogsLines.forEach(l => { l.percentageOfRevenue = calcPercent(l.amount); });

        const operatingRevenue: StatementGroup = {
            key: 'operating_revenue',
            title: 'إيرادات المبيعات والتشغيل',
            total: opRevTotal,
            percentageOfRevenue: calcPercent(opRevTotal),
            lines: operatingRevLines
        };

        const otherRevenue: StatementGroup = {
            key: 'other_revenue',
            title: 'إيرادات أخرى وعوائد متنوعة',
            total: otherRevTotal,
            percentageOfRevenue: calcPercent(otherRevTotal),
            lines: otherRevLines
        };

        const cogsTotal = sumLines(cogsLines);
        const costOfGoodsSold: StatementGroup = {
            key: 'cost_of_goods_sold',
            title: 'تكلفة البضاعة المباعة والمواد الأولية',
            total: cogsTotal,
            percentageOfRevenue: calcPercent(cogsTotal),
            lines: cogsLines
        };

        const grossProfit = totalRevenue - cogsTotal;
        const grossProfitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

        const operatingExpenses: StatementGroup[] = [];
        let totalOperatingExpenses = 0;

        for (const [key, group] of Object.entries(opExpGroupsMap)) {
            if (group.lines.length > 0) {
                const total = sumLines(group.lines);
                group.lines.forEach(l => { l.percentageOfRevenue = calcPercent(l.amount); });
                operatingExpenses.push({
                    key,
                    title: group.title,
                    total,
                    percentageOfRevenue: calcPercent(total),
                    lines: group.lines
                });
                totalOperatingExpenses += total;
            }
        }

        const operatingProfit = grossProfit - totalOperatingExpenses;
        const operatingProfitMargin = totalRevenue > 0 ? (operatingProfit / totalRevenue) * 100 : 0;

        const totalOtherExpenses = sumLines(otherExpLines);
        otherExpLines.forEach(l => { l.percentageOfRevenue = calcPercent(l.amount); });
        const otherExpenses: StatementGroup = {
            key: 'other_expenses',
            title: 'مصروفات أخرى وخسائر استثنائية',
            total: totalOtherExpenses,
            percentageOfRevenue: calcPercent(totalOtherExpenses),
            lines: otherExpLines
        };

        const netProfit = operatingProfit - totalOtherExpenses;
        const netProfitMargin = totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0;

        return {
            period: {
                startDate: filters.startDate || null,
                endDate: filters.endDate || null
            },
            branchId: filters.branchId ?? null,
            operatingRevenue,
            otherRevenue,
            totalRevenue,
            costOfGoodsSold,
            grossProfit,
            grossProfitMargin,
            operatingExpenses,
            totalOperatingExpenses,
            operatingProfit,
            operatingProfitMargin,
            otherExpenses,
            totalOtherExpenses,
            netProfit,
            netProfitMargin
        };
    }

    getBalanceSheet(filters: { asOfDate?: string; branchId?: number } = {}): BalanceSheetResult {
        const asOfDate = filters.asOfDate || new Date().toISOString().slice(0, 10);
        const params: any[] = [];
        const asOfClause = buildDateFilter('je.date', asOfDate, 'end', params);
        const branchClause = filters.branchId !== undefined ? 'AND je.branch_id = ?' : '';
        if (filters.branchId !== undefined) {
            params.push(filters.branchId);
        }

        const rows = this.db.prepare(`
            WITH eligible_lines AS (
                SELECT
                    jl.account_id,
                    ${BASE_DEBIT_EXPR} AS base_debit,
                    ${BASE_CREDIT_EXPR} AS base_credit
                FROM journal_lines jl
                INNER JOIN journal_entries je
                    ON je.id = jl.entry_id
                WHERE je.posted = 1
                ${asOfClause}
                ${branchClause}
            )
            SELECT
                a.id as account_id,
                a.code as account_code,
                a.name as account_name,
                a.type as account_type,
                a.parent_id,
                COALESCE(SUM(el.base_debit), 0) as total_debit,
                COALESCE(SUM(el.base_credit), 0) as total_credit
            FROM accounts a
            LEFT JOIN eligible_lines el
                ON el.account_id = a.id
            GROUP BY a.id
            HAVING a.is_active = 1 OR COUNT(el.account_id) > 0
            ORDER BY a.code ASC
        `).all(...params) as Array<{
            account_id: number;
            account_code: string;
            account_name: string;
            account_type: string;
            parent_id: number | null;
            total_debit: number;
            total_credit: number;
        }>;

        const currentAssetsLines: StatementLine[] = [];
        const fixedAssetsLines: StatementLine[] = [];
        const currentLiabilitiesLines: StatementLine[] = [];
        const longTermLiabilitiesLines: StatementLine[] = [];
        const capitalReservesLines: StatementLine[] = [];
        const partnersDrawingsLines: StatementLine[] = [];

        let revenueTotal = 0;
        let expenseTotal = 0;

        for (const row of rows) {
            const debit = Number(row.total_debit) || 0;
            const credit = Number(row.total_credit) || 0;

            if (row.account_type === 'ASSET') {
                // Check if contra-asset (accumulated depreciation 129x)
                const isContra = row.account_code.startsWith('129') || row.account_name.includes('مجمع') || row.account_name.includes('اهتلاك');
                const amount = isContra ? -(credit - debit) : (debit - credit);

                if (Math.abs(amount) > 0.0001) {
                    const line: StatementLine = {
                        accountId: row.account_id,
                        accountCode: row.account_code,
                        accountName: row.account_name,
                        amount
                    };
                    if (row.account_code.startsWith('12')) {
                        fixedAssetsLines.push(line);
                    } else {
                        currentAssetsLines.push(line);
                    }
                }
            } else if (row.account_type === 'LIABILITY') {
                const amount = credit - debit;
                if (Math.abs(amount) > 0.0001) {
                    const line: StatementLine = {
                        accountId: row.account_id,
                        accountCode: row.account_code,
                        accountName: row.account_name,
                        amount
                    };
                    if (row.account_code.startsWith('22')) {
                        longTermLiabilitiesLines.push(line);
                    } else {
                        currentLiabilitiesLines.push(line);
                    }
                }
            } else if (row.account_type === 'EQUITY') {
                const amount = credit - debit;
                if (Math.abs(amount) > 0.0001) {
                    const line: StatementLine = {
                        accountId: row.account_id,
                        accountCode: row.account_code,
                        accountName: row.account_name,
                        amount
                    };
                    if (row.account_code.startsWith('33')) {
                        partnersDrawingsLines.push(line);
                    } else {
                        capitalReservesLines.push(line);
                    }
                }
            } else if (row.account_type === 'REVENUE') {
                revenueTotal += (credit - debit);
            } else if (row.account_type === 'EXPENSE') {
                expenseTotal += (debit - credit);
            }
        }

        const sumLines = (lines: StatementLine[]) => lines.reduce((sum, l) => sum + l.amount, 0);

        const currentAssetsTotal = sumLines(currentAssetsLines);
        const fixedAssetsTotal = sumLines(fixedAssetsLines);
        const totalAssets = currentAssetsTotal + fixedAssetsTotal;

        const currentLiabilitiesTotal = sumLines(currentLiabilitiesLines);
        const longTermLiabilitiesTotal = sumLines(longTermLiabilitiesLines);
        const totalLiabilities = currentLiabilitiesTotal + longTermLiabilitiesTotal;

        const capitalReservesTotal = sumLines(capitalReservesLines);
        const partnersDrawingsTotal = sumLines(partnersDrawingsLines);
        const currentPeriodEarningsAmount = revenueTotal - expenseTotal;
        const totalEquity = capitalReservesTotal + partnersDrawingsTotal + currentPeriodEarningsAmount;

        const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;
        const difference = totalAssets - totalLiabilitiesAndEquity;
        const isBalanced = Math.abs(difference) < 0.01;

        return {
            asOfDate,
            branchId: filters.branchId ?? null,
            assets: {
                currentAssets: {
                    key: 'current_assets',
                    title: 'الأصول المتداولة (القصيرة الأجل)',
                    total: currentAssetsTotal,
                    lines: currentAssetsLines
                },
                fixedAssets: {
                    key: 'fixed_assets',
                    title: 'الأصول الثابتة وغير المتداولة',
                    total: fixedAssetsTotal,
                    lines: fixedAssetsLines
                },
                totalAssets
            },
            liabilities: {
                currentLiabilities: {
                    key: 'current_liabilities',
                    title: 'الالتزامات المتداولة (قصيرة الأجل)',
                    total: currentLiabilitiesTotal,
                    lines: currentLiabilitiesLines
                },
                longTermLiabilities: {
                    key: 'long_term_liabilities',
                    title: 'الالتزامات طويلة الأجل',
                    total: longTermLiabilitiesTotal,
                    lines: longTermLiabilitiesLines
                },
                totalLiabilities
            },
            equity: {
                capitalAndReserves: {
                    key: 'capital_and_reserves',
                    title: 'رأس المال والاحتياطيات والأرباح المدورة',
                    total: capitalReservesTotal,
                    lines: capitalReservesLines
                },
                partnersDrawings: {
                    key: 'partners_drawings',
                    title: 'جاري الشركاء والمسحوبات الشخصية',
                    total: partnersDrawingsTotal,
                    lines: partnersDrawingsLines
                },
                currentPeriodEarnings: {
                    title: 'صافي ربح / (خسارة) الفترة الحالية حتى تاريخه',
                    amount: currentPeriodEarningsAmount,
                    revenueTotal,
                    expenseTotal
                },
                totalEquity
            },
            totalLiabilitiesAndEquity,
            isBalanced,
            difference
        };
    }
}
