export type CategoryAppearance = {
    backgroundColor: string;
    textColor: '#111827' | '#ffffff';
};

export const normalizeCategoryColor = (value?: string | null): string | null => {
    if (!value) return null;
    const normalized = value.trim().toLowerCase();
    const shortHex = /^#([0-9a-f]{3})$/.exec(normalized);
    if (shortHex) {
        const [red, green, blue] = shortHex[1].split('');
        return `#${red}${red}${green}${green}${blue}${blue}`;
    }
    return /^#[0-9a-f]{6}$/.test(normalized) ? normalized : null;
};

export const getCategoryAppearance = (value?: string | null): CategoryAppearance | null => {
    const backgroundColor = normalizeCategoryColor(value);
    if (!backgroundColor) return null;

    const red = Number.parseInt(backgroundColor.slice(1, 3), 16);
    const green = Number.parseInt(backgroundColor.slice(3, 5), 16);
    const blue = Number.parseInt(backgroundColor.slice(5, 7), 16);
    const perceivedBrightness = ((red * 299) + (green * 587) + (blue * 114)) / 1000;

    return {
        backgroundColor,
        textColor: perceivedBrightness >= 160 ? '#111827' : '#ffffff'
    };
};
