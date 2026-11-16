export interface DateOnlyRange {
    startDate: string;
    endDate: string;
}

export type DatePresetId = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth';

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const parseDateOnly = (value: string): Date | undefined => {
    const match = DATE_ONLY_PATTERN.exec(value);
    if (!match) return undefined;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day, 12, 0, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
    return date;
};

export const formatDateOnly = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const dateOnlyInTimeZone = (date: Date, timeZone: string): string => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
};

export const addDateOnlyDays = (value: string, days: number): string => {
    const date = parseDateOnly(value);
    if (!date) return value;
    date.setDate(date.getDate() + days);
    return formatDateOnly(date);
};

export const getDatePresetRange = (
    preset: DatePresetId,
    now = new Date(),
    timeZone = 'UTC'
): DateOnlyRange => {
    const today = dateOnlyInTimeZone(now, timeZone);
    const todayDate = parseDateOnly(today)!;
    if (preset === 'today') return { startDate: today, endDate: today };
    if (preset === 'yesterday') {
        const yesterday = addDateOnlyDays(today, -1);
        return { startDate: yesterday, endDate: yesterday };
    }
    if (preset === 'last7') return { startDate: addDateOnlyDays(today, -6), endDate: today };
    if (preset === 'last30') return { startDate: addDateOnlyDays(today, -29), endDate: today };
    if (preset === 'thisMonth') {
        return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
    }
    const firstThisMonth = new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12);
    const lastPreviousMonth = new Date(todayDate.getFullYear(), todayDate.getMonth(), 0, 12);
    const firstPreviousMonth = new Date(lastPreviousMonth.getFullYear(), lastPreviousMonth.getMonth(), 1, 12);
    return {
        startDate: formatDateOnly(firstPreviousMonth),
        endDate: formatDateOnly(new Date(firstThisMonth.getFullYear(), firstThisMonth.getMonth(), 0, 12))
    };
};
