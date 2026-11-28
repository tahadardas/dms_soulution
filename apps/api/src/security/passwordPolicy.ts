import { AppError } from '../errors/errorContract';

const FORBIDDEN_PASSWORDS = new Set(['admin123', 'password', '12345678', 'qwerty123']);

export function assertStrongPassword(password: string): void {
    const value = String(password || '');
    const valid = value.length >= 10
        && value.length <= 128
        && /\p{L}/u.test(value)
        && /\p{N}/u.test(value)
        && /[^\p{L}\p{N}\s]/u.test(value)
        && !FORBIDDEN_PASSWORDS.has(value.toLocaleLowerCase('en-US'));
    if (!valid) {
        throw new AppError('PASSWORD_WEAK', 422, {
            minLength: 10,
            maxLength: 128,
            requiresLetter: true,
            requiresNumber: true,
            requiresSymbol: true,
        });
    }
}
