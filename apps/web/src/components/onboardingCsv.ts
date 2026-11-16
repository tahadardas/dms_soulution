export type ImportedProduct = {
    name: string;
    category: string;
    price: string;
    unit: string;
    cost: string;
    openingStock: string;
};

export type CsvImportError = {
    row: number;
    message: string;
};

export type CsvImportPreview = {
    delimiter: ',' | '،';
    products: ImportedProduct[];
    errors: CsvImportError[];
    skippedBlankRows: number;
};

type ProductField = keyof ImportedProduct | 'currency';

const HEADER_ALIASES: Record<string, ProductField> = {
    name: 'name', product: 'name', productname: 'name', item: 'name', 'اسم': 'name', 'الاسم': 'name', 'اسمالصنف': 'name', 'اسمالمنتج': 'name', 'الصنف': 'name',
    category: 'category', group: 'category', 'الفئة': 'category', 'التصنيف': 'category',
    price: 'price', saleprice: 'price', sellingprice: 'price', 'السعر': 'price', 'سعرالبيع': 'price',
    unit: 'unit', uom: 'unit', 'الوحدة': 'unit', 'وحدةالقياس': 'unit',
    cost: 'cost', unitcost: 'cost', 'التكلفة': 'cost', 'سعرالتكلفة': 'cost',
    openingstock: 'openingStock', openingquantity: 'openingStock', stock: 'openingStock', quantity: 'openingStock', 'الرصيدالافتتاحي': 'openingStock', 'المخزونالافتتاحي': 'openingStock', 'الكمية': 'openingStock',
    currency: 'currency', currencycode: 'currency', 'العملة': 'currency', 'رمزالعملة': 'currency'
};

function normalizeHeader(value: string): string {
    return value.trim().toLocaleLowerCase('en-US').replace(/[\s_\-./\\]+/g, '');
}

function normalizeArabicDigits(value: string): string {
    const arabic = '٠١٢٣٤٥٦٧٨٩';
    const persian = '۰۱۲۳۴۵۶۷۸۹';
    return value.replace(/[٠-٩۰-۹]/g, digit => {
        const arabicIndex = arabic.indexOf(digit);
        return String(arabicIndex >= 0 ? arabicIndex : persian.indexOf(digit));
    });
}

function parseNonNegativeNumber(value: string, label: string): { value: string; error?: string } {
    const trimmed = normalizeArabicDigits(value.trim());
    if (!trimmed) return { value: '' };
    const normalized = trimmed.replace(/[٬,\s]/g, '').replace('٫', '.');
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
        return { value: '', error: `${label} ليس رقمًا صالحًا` };
    }
    const numeric = Number(normalized);
    if (!Number.isFinite(numeric) || numeric < 0) {
        return { value: '', error: `${label} يجب أن يكون صفرًا أو أكبر` };
    }
    return { value: String(numeric) };
}

function delimiterScore(text: string, delimiter: ',' | '،'): number {
    let quoted = false;
    let score = 0;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (char === '"') {
            if (quoted && text[index + 1] === '"') index += 1;
            else quoted = !quoted;
        } else if (!quoted && (char === '\n' || char === '\r')) {
            break;
        } else if (!quoted && char === delimiter) {
            score += 1;
        }
    }
    return score;
}

export function parseDelimitedRows(source: string): { delimiter: ',' | '،'; rows: string[][]; errors: CsvImportError[] } {
    const text = source.replace(/^\uFEFF/, '');
    const delimiter: ',' | '،' = delimiterScore(text, '،') > delimiterScore(text, ',') ? '،' : ',';
    const rows: string[][] = [];
    const errors: CsvImportError[] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let logicalRow = 1;

    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                field += char;
            }
            continue;
        }
        if (char === '"' && field.length === 0) {
            quoted = true;
        } else if (char === delimiter) {
            row.push(field);
            field = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[index + 1] === '\n') index += 1;
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
            logicalRow += 1;
        } else {
            field += char;
        }
    }
    if (quoted) errors.push({ row: logicalRow, message: 'علامة اقتباس غير مغلقة' });
    if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return { delimiter, rows, errors };
}

export function buildProductImportPreview(source: string, expectedCurrency?: string): CsvImportPreview {
    const parsed = parseDelimitedRows(source);
    const errors = [...parsed.errors];
    const nonBlankRows = parsed.rows.filter(row => row.some(cell => cell.trim() !== ''));
    const skippedBlankRows = parsed.rows.length - nonBlankRows.length;
    if (nonBlankRows.length === 0) {
        return { delimiter: parsed.delimiter, products: [], errors: [{ row: 1, message: 'الملف فارغ' }], skippedBlankRows };
    }

    const header = nonBlankRows[0];
    const mapped = header.map(value => HEADER_ALIASES[normalizeHeader(value)]);
    if (!mapped.includes('name')) errors.push({ row: 1, message: 'عمود اسم الصنف مطلوب' });
    const seen = new Set<ProductField>();
    mapped.forEach((field, index) => {
        if (!field) errors.push({ row: 1, message: `عنوان العمود ${index + 1} غير معروف: ${header[index] || 'فارغ'}` });
        else if (seen.has(field)) errors.push({ row: 1, message: `العمود ${header[index]} مكرر` });
        else seen.add(field);
    });
    if (errors.some(error => error.row === 1)) {
        return { delimiter: parsed.delimiter, products: [], errors, skippedBlankRows };
    }

    const products: ImportedProduct[] = [];
    nonBlankRows.slice(1).forEach((cells, index) => {
        const rowNumber = index + 2;
        if (cells.length !== header.length) {
            errors.push({ row: rowNumber, message: `عدد الأعمدة ${cells.length} لا يطابق العناوين ${header.length}` });
            return;
        }
        const values: Partial<Record<ProductField, string>> = {};
        mapped.forEach((field, column) => { if (field) values[field] = cells[column].trim(); });
        if (!values.name) {
            errors.push({ row: rowNumber, message: 'اسم الصنف مطلوب' });
            return;
        }
        if ((values.name?.length || 0) > 240) {
            errors.push({ row: rowNumber, message: 'اسم الصنف أطول من 240 حرفًا' });
            return;
        }
        const price = parseNonNegativeNumber(values.price || '', 'السعر');
        const cost = parseNonNegativeNumber(values.cost || '', 'التكلفة');
        const openingStock = parseNonNegativeNumber(values.openingStock || '', 'الرصيد الافتتاحي');
        const numericError = price.error || cost.error || openingStock.error;
        if (numericError) {
            errors.push({ row: rowNumber, message: numericError });
            return;
        }
        if (values.currency && expectedCurrency) {
            const entered = values.currency.trim().toLocaleUpperCase('en-US');
            const expected = expectedCurrency.trim().toLocaleUpperCase('en-US');
            if (entered !== expected) {
                errors.push({ row: rowNumber, message: `عملة الصف ${entered} لا تطابق عملة النظام ${expected}` });
                return;
            }
        }
        products.push({
            name: values.name,
            category: values.category || 'عام',
            price: price.value,
            unit: values.unit || 'قطعة',
            cost: cost.value,
            openingStock: openingStock.value
        });
    });
    return { delimiter: parsed.delimiter, products, errors, skippedBlankRows };
}
