// The API stores timestamps as UTC ("YYYY-MM-DD HH:MM:SS", no zone marker). Parse them as UTC so the
// browser shows the computer's local time instead of treating the UTC clock reading as local time.
export const parseServerDate = (value: string | number | Date | null | undefined): Date => {
    if (value instanceof Date) return value;
    if (typeof value === 'number') return new Date(value);
    const raw = String(value ?? '').trim();
    if (!raw) return new Date(NaN);
    const iso = raw.replace(' ', 'T');
    return new Date(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(iso) || !/T\d\d:\d\d/.test(iso) ? iso : `${iso}Z`);
};
