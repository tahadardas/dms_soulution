import type { Database } from 'better-sqlite3';
import { AppError } from '../errors/errorContract';

export interface CurrencyConfiguration {
    currencyCode: string;
    baseCurrencyCode: string;
    currencySymbol: string;
    exchangeRate: number;
}

export class CurrencyService {
    constructor(private readonly db: Database) {}

    getConfiguration(): CurrencyConfiguration {
        const row = this.db.prepare("SELECT value FROM settings WHERE key = 'accounting'").get() as { value: string } | undefined;
        let value: Record<string, unknown> = {};
        try {
            value = row ? JSON.parse(row.value) : {};
        } catch {
            value = {};
        }
        const currencyCode = this.normalizeCode(value.currencyCode, 'SYP');
        const baseCurrencyCode = this.normalizeCode(value.baseCurrencyCode, currencyCode);
        const configuredRate = Number(value.exchangeRate || 1);
        return {
            currencyCode,
            baseCurrencyCode,
            currencySymbol: String(value.currencySymbol || (baseCurrencyCode === 'SYP' ? 'ل.س' : baseCurrencyCode)),
            exchangeRate: currencyCode === baseCurrencyCode ? 1 : (configuredRate > 0 ? configuredRate : 1)
        };
    }

    resolve(transactionCurrency?: string | null, exchangeRate?: number | null) {
        const config = this.getConfiguration();
        const currencyCode = this.normalizeCode(transactionCurrency, config.currencyCode);
        const rate = currencyCode === config.baseCurrencyCode
            ? 1
            : (Number(exchangeRate || config.exchangeRate) > 0 ? Number(exchangeRate || config.exchangeRate) : 1);
        return { ...config, currencyCode, exchangeRate: rate };
    }

    toBase(amount: number, transactionCurrency?: string | null, exchangeRate?: number | null): number {
        const resolved = this.resolve(transactionCurrency, exchangeRate);
        return amount * resolved.exchangeRate;
    }

    assertPosBaseCurrencyCompatible(): CurrencyConfiguration {
        const config = this.getConfiguration();
        if (config.currencyCode !== config.baseCurrencyCode || Math.abs(config.exchangeRate - 1) > 0.000001) {
            throw new AppError('CURRENCY_CONFIGURATION_INVALID', 409, {
                currencyCode: config.currencyCode,
                baseCurrencyCode: config.baseCurrencyCode,
                exchangeRate: config.exchangeRate
            });
        }
        return config;
    }

    resolveStoredTransactionCurrency(stored: {
        currency_code?: string | null;
        base_currency_code?: string | null;
        exchange_rate?: number | null;
        total_amount?: number | null;
        base_total_amount?: number | null;
    }): {
        currencyCode: string;
        baseCurrencyCode: string;
        exchangeRate: number;
        totalAmount: number;
        baseTotalAmount: number;
    } {
        const activeConfig = this.assertPosBaseCurrencyCompatible();
        const rawCurrency = stored.currency_code ? String(stored.currency_code).trim().toUpperCase() : null;
        const rawBase = stored.base_currency_code ? String(stored.base_currency_code).trim().toUpperCase() : null;
        if (rawCurrency && !/^[A-Z]{3}$/.test(rawCurrency)) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, { reason: 'invalid_currency_code', rawCurrency });
        }
        if (rawBase && !/^[A-Z]{3}$/.test(rawBase)) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, { reason: 'invalid_base_currency_code', rawBase });
        }

        const storedCurrency = rawCurrency || activeConfig.currencyCode;
        const storedBaseCurrency = rawBase || activeConfig.baseCurrencyCode;
        const hasRate = stored.exchange_rate !== null && stored.exchange_rate !== undefined;
        const storedRate = hasRate ? Number(stored.exchange_rate) : (storedCurrency === storedBaseCurrency ? 1 : NaN);

        if (!Number.isFinite(storedRate) || storedRate <= 0) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'invalid_stored_exchange_rate',
                exchangeRate: stored.exchange_rate ?? null
            });
        }

        if (storedBaseCurrency !== activeConfig.baseCurrencyCode || storedCurrency !== activeConfig.currencyCode) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'currency_mismatch_with_current_register',
                storedCurrency,
                storedBaseCurrency,
                activeBaseCurrency: activeConfig.baseCurrencyCode
            });
        }

        if (storedCurrency === storedBaseCurrency && Math.abs(storedRate - 1) > 0.000001) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'base_currency_rate_not_one',
                storedCurrency,
                storedBaseCurrency,
                exchangeRate: storedRate
            });
        }

        const totalAmount = Number(stored.total_amount ?? 0);
        if (!Number.isFinite(totalAmount) || totalAmount < 0) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'invalid_stored_total_amount',
                totalAmount: stored.total_amount ?? null
            });
        }

        const hasStoredBase = stored.base_total_amount !== null && stored.base_total_amount !== undefined;
        const rawBaseTotal = hasStoredBase ? Number(stored.base_total_amount) : NaN;
        if (hasStoredBase && (!Number.isFinite(rawBaseTotal) || rawBaseTotal < 0)) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'invalid_stored_base_total_amount',
                baseTotalAmount: stored.base_total_amount ?? null
            });
        }

        const expectedBaseTotal = totalAmount * storedRate;
        const precisionTolerance = storedBaseCurrency === 'SYP' ? 1 : 0.02;

        // Allow legacy fallback ONLY when transaction is provably 1:1 base currency and original historical column was unpopulated.
        const isProvablyOneToOneBase = storedCurrency === storedBaseCurrency && Math.abs(storedRate - 1) <= 0.000001;
        if (totalAmount > 0 && (!hasStoredBase || rawBaseTotal <= 0)) {
            if (!isProvablyOneToOneBase) {
                throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                    reason: 'missing_base_total_for_non_zero_order',
                    totalAmount,
                    storedCurrency,
                    storedRate
                });
            }
            return {
                currencyCode: storedCurrency,
                baseCurrencyCode: storedBaseCurrency,
                exchangeRate: 1,
                totalAmount,
                baseTotalAmount: totalAmount
            };
        }

        if (hasStoredBase && Math.abs(rawBaseTotal - expectedBaseTotal) > precisionTolerance) {
            throw new AppError('CURRENCY_HISTORICAL_MISMATCH', 409, {
                reason: 'base_total_fx_mismatch',
                totalAmount,
                exchangeRate: storedRate,
                expectedBaseTotal,
                storedBaseTotal: rawBaseTotal
            });
        }

        return {
            currencyCode: storedCurrency,
            baseCurrencyCode: storedBaseCurrency,
            exchangeRate: storedRate,
            totalAmount,
            baseTotalAmount: hasStoredBase ? rawBaseTotal : expectedBaseTotal
        };
    }

    private normalizeCode(value: unknown, fallback: string): string {
        const code = String(value || fallback).trim().toUpperCase();
        return /^[A-Z]{3}$/.test(code) ? code : fallback;
    }
}
