import Database, { Database as DatabaseType } from 'better-sqlite3';
import { getDB } from '../database';
import { AuditService } from './audit';
import crypto from 'crypto';

export interface AIInsight {
    id: string;
    type: 'ANOMALY' | 'CLASSIFICATION' | 'FORECAST';
    status: 'PENDING' | 'APPLIED' | 'DISMISSED';
    sourceType: string;
    sourceId: string;
    title: string;
    explanation: string;
    suggestedData?: any;
    createdAt: string;
}

export class InsightService {
    private db: DatabaseType;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    // Heuristics: Cost Anomaly Detection
    async checkCostAnomaly(productId: number, newCost: number) {
        const product = this.db.prepare('SELECT name, cost FROM products WHERE id = ?').get(productId) as any;
        if (!product || product.cost === 0) return;

        const variance = Math.abs((newCost - product.cost) / product.cost);
        if (variance > 0.2) { // 20% variance threshold
            const id = crypto.randomUUID();
            this.db.prepare(`
                INSERT INTO ai_insights (id, type, status, source_type, source_id, title, explanation, suggested_data)
                VALUES (?, 'ANOMALY', 'PENDING', 'product', ?, ?, ?, ?)
            `).run(
                id,
                productId.toString(),
                `Cost Anomaly: ${product.name}`,
                `Significant cost variance detected (${(variance * 100).toFixed(1)}%). Previous: ${product.cost}, New: ${newCost}.`,
                JSON.stringify({ oldCost: product.cost, newCost: newCost })
            );
        }
    }

    // Heuristics: Account Classification Suggestion
    async suggestAccountClassification(accountName: string, accountId: number) {
        let suggestedType = '';
        const lowerName = accountName.toLowerCase();

        if (lowerName.includes('bank') || lowerName.includes('cash')) suggestedType = 'ASSET';
        else if (lowerName.includes('payable') || lowerName.includes('loan')) suggestedType = 'LIABILITY';
        else if (lowerName.includes('sales') || lowerName.includes('revenue')) suggestedType = 'REVENUE';
        else if (lowerName.includes('expense') || lowerName.includes('rent') || lowerName.includes('salary')) suggestedType = 'EXPENSE';

        if (suggestedType) {
            const id = crypto.randomUUID();
            this.db.prepare(`
                INSERT INTO ai_insights (id, type, status, source_type, source_id, title, explanation, suggested_data)
                VALUES (?, 'CLASSIFICATION', 'PENDING', 'account', ?, ?, ?, ?)
            `).run(
                id,
                accountId.toString(),
                'Account Classification Suggestion',
                `Based on the name "${accountName}", this account seems to be of type ${suggestedType}.`,
                JSON.stringify({ type: suggestedType })
            );
        }
    }

    getPendingInsights() {
        const rows = this.db.prepare(`
            SELECT *
            FROM ai_insights
            WHERE status = 'PENDING'
            ORDER BY created_at DESC, id
        `).all() as any[];
        return {
            items: rows.map(row => {
                let suggestedData: Record<string, unknown> = {};
                try {
                    const parsed = JSON.parse(row.suggested_data || '{}');
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) suggestedData = parsed;
                } catch {
                    suggestedData = {};
                }

                let currentValue: unknown = null;
                let sourceName = `${row.source_type} #${row.source_id}`;
                if (row.source_type === 'product') {
                    const source = this.db.prepare('SELECT name, cost FROM products WHERE id = ?').get(row.source_id) as any;
                    if (source) {
                        sourceName = source.name;
                        currentValue = Number(source.cost || 0);
                    }
                } else if (row.source_type === 'account') {
                    const source = this.db.prepare('SELECT name, type FROM accounts WHERE id = ?').get(row.source_id) as any;
                    if (source) {
                        sourceName = source.name;
                        currentValue = source.type;
                    }
                }

                const suggestedValue = row.type === 'ANOMALY'
                    ? suggestedData.newCost ?? null
                    : suggestedData.type ?? null;
                const estimatedEffect = row.type === 'ANOMALY' && Number.isFinite(Number(currentValue)) && Number.isFinite(Number(suggestedValue))
                    ? Number(suggestedValue) - Number(currentValue)
                    : null;

                return {
                    id: row.id,
                    type: row.type,
                    status: row.status,
                    sourceType: row.source_type,
                    sourceId: row.source_id,
                    sourceName,
                    title: row.title,
                    reason: row.explanation,
                    currentValue,
                    suggestedValue,
                    estimatedEffect,
                    supportingEvidence: row.explanation,
                    createdAt: row.created_at
                };
            })
        };
    }

    async applyInsight(insightId: string, userId: number) {
        const insight = this.db.prepare('SELECT * FROM ai_insights WHERE id = ?').get(insightId) as any;
        if (!insight || insight.status !== 'PENDING') throw new Error('Insight not found or already processed');

        let suggestedData: Record<string, any> = {};
        try {
            const parsed = JSON.parse(insight.suggested_data || '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
            suggestedData = parsed;
        } catch {
            throw new Error('بيانات الاقتراح غير صالحة ولا يمكن اعتمادها.');
        }

        this.db.transaction(() => {
            if (insight.type === 'CLASSIFICATION' && insight.source_type === 'account') {
                if (!['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].includes(suggestedData.type)) {
                    throw new Error('تصنيف الحساب المقترح غير صالح.');
                }
                this.db.prepare('UPDATE accounts SET type = ? WHERE id = ?').run(suggestedData.type, insight.source_id);
            } else if (insight.type === 'ANOMALY' && insight.source_type === 'product') {
                const newCost = Number(suggestedData.newCost);
                if (!Number.isFinite(newCost) || newCost < 0) throw new Error('التكلفة المقترحة غير صالحة.');
                this.db.prepare('UPDATE products SET cost = ? WHERE id = ?').run(newCost, insight.source_id);
            } else {
                throw new Error('نوع الاقتراح غير مدعوم للاعتماد.');
            }

            const reviewed = this.db.prepare(`
                UPDATE ai_insights 
                SET status = 'APPLIED', reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ? 
                WHERE id = ? AND status = 'PENDING'
            `).run(userId, insightId);
            if (reviewed.changes !== 1) throw new Error('تمت مراجعة الاقتراح من مستخدم آخر.');

            AuditService.log({
                userId,
                action: 'AI_INSIGHT.APPLY',
                details: { insightId, type: insight.type, sourceId: insight.source_id }
            });
        })();
    }

    async dismissInsight(insightId: string, userId: number) {
        const updated = this.db.prepare(`
            UPDATE ai_insights 
            SET status = 'DISMISSED', reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ? 
            WHERE id = ? AND status = 'PENDING'
        `).run(userId, insightId);
        if (updated.changes !== 1) throw new Error('الاقتراح غير موجود أو تمت مراجعته مسبقًا.');

        AuditService.log({
            userId,
            action: 'AI_INSIGHT.DISMISS',
            details: { insightId }
        });
    }
}
