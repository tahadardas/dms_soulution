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

    private normalizeCode(value: unknown, fallback: string): string {
        const code = String(value || fallback).trim().toUpperCase();
        return /^[A-Z]{3}$/.test(code) ? code : fallback;
    }
}
