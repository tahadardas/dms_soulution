/**
 * POS Print Engine - Arabic HTML Receipt & Kitchen KOT Generator
 * RTL layout, HTML sanitization, tabular formatting, QR Code & reprint watermarks
 */

import { ReceiptData, KitchenReceiptData, ReceiptItem, KitchenReceiptItem } from './types';

/**
 * Sanitize text to prevent HTML injection and broken tags
 */
export function sanitizeHtml(input: unknown): string {
    if (input === null || input === undefined) return '';
    return String(input)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Format currency amounts consistently
 */
export function formatMoney(amount: number): string {
    const val = Number(amount) || 0;
    return val.toFixed(2);
}

/**
 * Translate order types to Arabic
 */
function translateOrderType(type?: string): string {
    switch (type) {
        case 'dine_in': return 'محلي (صالة)';
        case 'takeaway': return 'سفري (تيك أواي)';
        case 'delivery': return 'توصيل خارجي';
        default: return type ? sanitizeHtml(type) : 'محلي';
    }
}

/**
 * Generate standard HTML for Cashier Sales Receipt
 */
export function generateReceiptHtml(receipt: ReceiptData, options?: { dotsPerLine?: number }): string {
    const dots = options?.dotsPerLine || 576;
    const isReprint = Boolean(receipt.isReprint);
    const reprint = receipt.reprintInfo;

    const itemsHtml = receipt.items.map((item: ReceiptItem) => {
        const itemTotal = item.totalPrice !== undefined ? item.totalPrice : (item.qty * item.unitPrice);
        const notesHtml = item.notes ? `<div class="item-notes">* ${sanitizeHtml(item.notes)}</div>` : '';
        const modifiersHtml = item.modifiers && item.modifiers.length > 0
            ? `<div class="item-modifiers">${item.modifiers.map(m => `+ ${sanitizeHtml(m)}`).join('<br/>')}</div>`
            : '';

        return `
            <tr>
                <td class="col-name">
                    <span class="name-text">${sanitizeHtml(item.name)}</span>
                    ${notesHtml}
                    ${modifiersHtml}
                </td>
                <td class="col-qty">${item.qty}</td>
                <td class="col-price">${formatMoney(item.unitPrice)}</td>
                <td class="col-total">${formatMoney(itemTotal)}</td>
            </tr>
        `;
    }).join('');

    const taxesHtml = (receipt.taxes || []).map(tax => `
        <div class="summary-line">
            <span>${sanitizeHtml(tax.name)}${tax.rate ? ` (${tax.rate}%)` : ''}:</span>
            <span>${formatMoney(tax.amount)}</span>
        </div>
    `).join('');

    const paymentsHtml = (receipt.payments || []).map(pay => `
        <div class="summary-line">
            <span>طريقة الدفع (${sanitizeHtml(pay.method)}):</span>
            <span>${formatMoney(pay.amount)}</span>
        </div>
    `).join('');

    const discountHtml = receipt.discount && receipt.discount.amount > 0 ? `
        <div class="summary-line discount-line">
            <span>الخصم ${receipt.discount.label ? `(${sanitizeHtml(receipt.discount.label)})` : ''}:</span>
            <span>-${formatMoney(receipt.discount.amount)}</span>
        </div>
    ` : '';

    const reprintBannerHtml = isReprint ? `
        <div class="reprint-banner">
            <div class="reprint-title">*** نسخة إعادة طباعة ***</div>
            ${reprint ? `
                <div class="reprint-detail">الموظف: ${sanitizeHtml(reprint.actorName)}</div>
                <div class="reprint-detail">السبب: ${sanitizeHtml(reprint.reason)}</div>
                <div class="reprint-detail">التاريخ: ${sanitizeHtml(reprint.reprintAt)}</div>
            ` : ''}
        </div>
    ` : '';

    const qrCodeHtml = receipt.footer?.qrCodeData ? `
        <div class="qr-container">
            <img src="${sanitizeHtml(receipt.footer.qrCodeData)}" alt="QR Code" class="qr-code" />
        </div>
    ` : '';

    return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
    <meta charset="utf-8">
    <title>فاتورة - ${sanitizeHtml(receipt.order.orderNumber)}</title>
    <style>
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            -webkit-print-color-adjust: exact;
        }
        body {
            width: ${dots}px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Tahoma, "Cairo", "Traditional Arabic", sans-serif;
            background-color: #ffffff;
            color: #000000;
            padding: 8px 12px;
            font-size: 15px;
            line-height: 1.35;
            direction: rtl;
            text-align: right;
        }
        .text-center { text-align: center; }
        .text-bold { font-weight: bold; }
        
        .reprint-banner {
            border: 2px dashed #000;
            padding: 6px;
            margin-bottom: 10px;
            text-align: center;
            background: #fff;
        }
        .reprint-title { font-size: 16px; font-weight: bold; }
        .reprint-detail { font-size: 12px; }

        .header {
            text-align: center;
            margin-bottom: 12px;
            border-bottom: 1px dashed #000;
            padding-bottom: 8px;
        }
        .restaurant-name {
            font-size: 22px;
            font-weight: 900;
            margin-bottom: 4px;
        }
        .header-sub {
            font-size: 13px;
            margin-bottom: 2px;
        }

        .meta-section {
            border-bottom: 1px dashed #000;
            padding-bottom: 8px;
            margin-bottom: 10px;
            font-size: 13px;
        }
        .meta-row {
            display: flex;
            justify-content: space-between;
            margin-bottom: 3px;
        }

        table.items-table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 10px;
            font-size: 14px;
        }
        table.items-table th {
            border-top: 1px solid #000;
            border-bottom: 1px solid #000;
            padding: 6px 2px;
            font-weight: bold;
        }
        table.items-table td {
            padding: 6px 2px;
            vertical-align: top;
            border-bottom: 1px dotted #ccc;
        }
        .col-name { width: 48%; text-align: right; }
        .col-qty { width: 14%; text-align: center; }
        .col-price { width: 18%; text-align: left; }
        .col-total { width: 20%; text-align: left; font-weight: bold; }
        
        .name-text { font-weight: bold; }
        .item-notes { font-size: 12px; font-style: italic; color: #222; margin-top: 2px; }
        .item-modifiers { font-size: 12px; color: #333; margin-top: 2px; }

        .summary-section {
            border-top: 1px solid #000;
            padding-top: 8px;
            margin-bottom: 12px;
            font-size: 14px;
        }
        .summary-line {
            display: flex;
            justify-content: space-between;
            margin-bottom: 4px;
        }
        .discount-line { color: #000; }
        
        .total-box {
            display: flex;
            justify-content: space-between;
            border-top: 2px solid #000;
            border-bottom: 2px solid #000;
            padding: 8px 4px;
            margin: 8px 0;
            font-size: 18px;
            font-weight: 900;
        }

        .footer {
            text-align: center;
            border-top: 1px dashed #000;
            padding-top: 10px;
            font-size: 13px;
        }
        .qr-container {
            display: flex;
            justify-content: center;
            margin: 10px 0;
        }
        .qr-code {
            width: 150px;
            height: 150px;
            display: block;
        }
    </style>
</head>
<body>
    ${reprintBannerHtml}

    <div class="header">
        <div class="restaurant-name">${sanitizeHtml(receipt.header.restaurantName)}</div>
        ${receipt.header.branchName ? `<div class="header-sub">${sanitizeHtml(receipt.header.branchName)}</div>` : ''}
        ${receipt.header.taxNumber ? `<div class="header-sub">الرقم الضريبي: ${sanitizeHtml(receipt.header.taxNumber)}</div>` : ''}
        ${receipt.header.crNumber ? `<div class="header-sub">س.ت: ${sanitizeHtml(receipt.header.crNumber)}</div>` : ''}
        ${receipt.header.phone ? `<div class="header-sub">هاتف: ${sanitizeHtml(receipt.header.phone)}</div>` : ''}
        ${receipt.header.address ? `<div class="header-sub">${sanitizeHtml(receipt.header.address)}</div>` : ''}
    </div>

    <div class="meta-section">
        <div class="meta-row">
            <span><strong>رقم الطلب:</strong> ${sanitizeHtml(receipt.order.orderNumber)}</span>
            <span><strong>النوع:</strong> ${translateOrderType(receipt.order.orderType)}</span>
        </div>
        ${receipt.order.invoiceNumber ? `
        <div class="meta-row">
            <span><strong>رقم الفاتورة:</strong> ${sanitizeHtml(receipt.order.invoiceNumber)}</span>
            ${receipt.order.tableNumber ? `<span><strong>طاولة:</strong> ${sanitizeHtml(receipt.order.tableNumber)}</span>` : ''}
        </div>` : ''}
        <div class="meta-row">
            <span><strong>التاريخ:</strong> ${sanitizeHtml(receipt.order.date)}</span>
            <span><strong>الوقت:</strong> ${sanitizeHtml(receipt.order.time)}</span>
        </div>
        ${receipt.order.cashierName ? `
        <div class="meta-row">
            <span><strong>الكاشير:</strong> ${sanitizeHtml(receipt.order.cashierName)}</span>
            ${receipt.order.serverName ? `<span><strong>الويتر:</strong> ${sanitizeHtml(receipt.order.serverName)}</span>` : ''}
        </div>` : ''}
        ${receipt.customer?.name ? `
        <div class="meta-row">
            <span><strong>العميل:</strong> ${sanitizeHtml(receipt.customer.name)}</span>
            ${receipt.customer.phone ? `<span><strong>الهاتف:</strong> ${sanitizeHtml(receipt.customer.phone)}</span>` : ''}
        </div>` : ''}
    </div>

    <table class="items-table">
        <thead>
            <tr>
                <th class="col-name">الصنف</th>
                <th class="col-qty">الكمية</th>
                <th class="col-price">السعر</th>
                <th class="col-total">المجموع</th>
            </tr>
        </thead>
        <tbody>
            ${itemsHtml}
        </tbody>
    </table>

    <div class="summary-section">
        <div class="summary-line">
            <span>المجموع الفرعي:</span>
            <span>${formatMoney(receipt.subtotal)}</span>
        </div>
        ${discountHtml}
        ${taxesHtml}
        ${receipt.serviceCharge ? `
        <div class="summary-line">
            <span>خدمة الضيافة:</span>
            <span>${formatMoney(receipt.serviceCharge)}</span>
        </div>` : ''}

        <div class="total-box">
            <span>الإجمالي النهائي:</span>
            <span>${formatMoney(receipt.total)}</span>
        </div>

        ${paymentsHtml}
        ${receipt.change !== undefined && receipt.change > 0 ? `
        <div class="summary-line">
            <span>المتبقي للعميل:</span>
            <span>${formatMoney(receipt.change)}</span>
        </div>` : ''}
    </div>

    ${qrCodeHtml}

    <div class="footer">
        ${receipt.footer?.notes ? `<div>${sanitizeHtml(receipt.footer.notes)}</div>` : '<div>شكراً لزيارتكم! نتشرف بخدمتكم دائماً</div>'}
        ${receipt.footer?.wifiPassword ? `<div>شبكة Wi-Fi: ${sanitizeHtml(receipt.footer.wifiPassword)}</div>` : ''}
    </div>
</body>
</html>`;
}

/**
 * Generate standard HTML for Kitchen Order Ticket (KOT)
 * Features extra large typography, high contrast, NO prices/amounts, and clear item notes
 */
export function generateKitchenKotHtml(kot: KitchenReceiptData, options?: { dotsPerLine?: number }): string {
    const dots = options?.dotsPerLine || 576;
    const isReprint = Boolean(kot.isReprint);
    const reprint = kot.reprintInfo;

    const itemsHtml = kot.items.map((item: KitchenReceiptItem) => {
        const notesHtml = item.notes ? `<div class="kot-item-notes">*** ${sanitizeHtml(item.notes)} ***</div>` : '';
        const modifiersHtml = item.modifiers && item.modifiers.length > 0
            ? `<div class="kot-item-mods">${item.modifiers.map(m => `+ ${sanitizeHtml(m)}`).join('<br/>')}</div>`
            : '';

        return `
            <div class="kot-item-row">
                <div class="kot-qty-badge">[ ${item.qty} ]</div>
                <div class="kot-item-details">
                    <div class="kot-item-name">${sanitizeHtml(item.name)}</div>
                    ${notesHtml}
                    ${modifiersHtml}
                </div>
            </div>
        `;
    }).join('');

    const reprintBannerHtml = isReprint ? `
        <div class="kot-reprint-banner">
            <div class="kot-reprint-title">*** إعادة طباعة للمطبخ ***</div>
            ${reprint ? `<div>الموظف: ${sanitizeHtml(reprint.actorName)} | السبب: ${sanitizeHtml(reprint.reason)}</div>` : ''}
        </div>
    ` : '';

    return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
    <meta charset="utf-8">
    <title>طلب مطبخ - ${sanitizeHtml(kot.order.orderNumber)}</title>
    <style>
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            -webkit-print-color-adjust: exact;
        }
        body {
            width: ${dots}px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Tahoma, "Cairo", sans-serif;
            background-color: #ffffff;
            color: #000000;
            padding: 10px 14px;
            font-size: 18px;
            line-height: 1.3;
            direction: rtl;
            text-align: right;
        }
        .kot-reprint-banner {
            border: 3px solid #000;
            padding: 6px;
            margin-bottom: 8px;
            text-align: center;
            font-size: 14px;
            font-weight: bold;
        }
        .kot-reprint-title { font-size: 18px; }

        .kot-header {
            border-bottom: 3px solid #000;
            padding-bottom: 8px;
            margin-bottom: 10px;
        }
        .kot-title-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .kot-station {
            font-size: 22px;
            font-weight: 900;
            background: #000;
            color: #fff;
            padding: 2px 8px;
            border-radius: 4px;
        }
        .kot-table-badge {
            font-size: 26px;
            font-weight: 900;
            border: 2px solid #000;
            padding: 2px 10px;
        }
        .kot-meta {
            margin-top: 6px;
            font-size: 15px;
            display: flex;
            justify-content: space-between;
        }

        .kot-items-container {
            margin-top: 10px;
            border-bottom: 3px solid #000;
            padding-bottom: 10px;
        }
        .kot-item-row {
            display: flex;
            align-items: flex-start;
            margin-bottom: 12px;
            padding-bottom: 8px;
            border-bottom: 1px dashed #888;
        }
        .kot-qty-badge {
            font-size: 24px;
            font-weight: 900;
            min-width: 65px;
            text-align: center;
            margin-left: 10px;
        }
        .kot-item-details {
            flex: 1;
        }
        .kot-item-name {
            font-size: 20px;
            font-weight: 800;
        }
        .kot-item-notes {
            font-size: 17px;
            font-weight: bold;
            color: #000;
            margin-top: 4px;
            background-color: #f0f0f0;
            padding: 2px 4px;
        }
        .kot-item-mods {
            font-size: 15px;
            margin-top: 2px;
        }

        .kot-footer {
            margin-top: 8px;
            font-size: 14px;
            display: flex;
            justify-content: space-between;
        }
    </style>
</head>
<body>
    ${reprintBannerHtml}

    <div class="kot-header">
        <div class="kot-title-row">
            <span class="kot-station">${kot.station ? sanitizeHtml(kot.station) : 'طلب المطبخ'}</span>
            ${kot.order.tableNumber ? `<span class="kot-table-badge">طاولة: ${sanitizeHtml(kot.order.tableNumber)}</span>` : `<span class="kot-table-badge">${translateOrderType(kot.order.orderType)}</span>`}
        </div>
        <div class="kot-meta">
            <span><strong>طلب:</strong> #${sanitizeHtml(kot.order.orderNumber)}</span>
            <span><strong>الوقت:</strong> ${sanitizeHtml(kot.order.time)}</span>
            <span><strong>التاريخ:</strong> ${sanitizeHtml(kot.order.date)}</span>
        </div>
        ${kot.order.serverName ? `
        <div class="kot-meta" style="margin-top:2px;">
            <span><strong>الويتر:</strong> ${sanitizeHtml(kot.order.serverName)}</span>
        </div>` : ''}
    </div>

    <div class="kot-items-container">
        ${itemsHtml}
    </div>

    <div class="kot-footer">
        ${kot.notes ? `<div><strong>ملاحظات عامة:</strong> ${sanitizeHtml(kot.notes)}</div>` : ''}
        <div>وقت الطباعة: ${new Date().toLocaleTimeString('ar-EG')}</div>
    </div>
</body>
</html>`;
}
