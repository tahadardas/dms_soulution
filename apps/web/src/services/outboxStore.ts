const DB_NAME = 'dms-outbox';
const DB_VERSION = 2;
const STORE_NAME = 'pending-orders';

export interface OutboxEntry {
    id: string;
    clientOrderUuid: string;
    data: Record<string, unknown>;
    status: 'pending' | 'syncing' | 'synced' | 'needs-attention' | 'failed';
    createdAt: string;
    lastAttemptAt?: string;
    error?: string;
    attemptCount: number;
    syncedAt?: string;
    serverResult?: Record<string, unknown>;
    // Table-check additions replay against a known open check instead of
    // creating a second account. Undefined preserves the legacy order shape.
    kind?: 'order' | 'add-items';
    orderId?: string;
}

function openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                store.createIndex('clientOrderUuid', 'clientOrderUuid', { unique: true });
                store.createIndex('status', 'status', { unique: false });
            } else if ((event as IDBVersionChangeEvent).oldVersion < 2) {
                const store = req.transaction!.objectStore(STORE_NAME);
                const cursorRequest = store.openCursor();
                cursorRequest.onsuccess = () => {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    if (cursor.value?.status === 'failed') {
                        cursor.update({ ...cursor.value, status: 'needs-attention' });
                    }
                    cursor.continue();
                };
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export const outboxStore = {
    async add(entry: OutboxEntry): Promise<void> {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).add(entry);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async getAll(status?: OutboxEntry['status']): Promise<OutboxEntry[]> {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = status ? store.index('status').getAll(status) : store.getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    async update(id: string, updates: Partial<OutboxEntry>): Promise<void> {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const getReq = store.get(id);
            getReq.onsuccess = () => {
                const entry = getReq.result;
                if (entry) {
                    Object.assign(entry, updates);
                    store.put(entry);
                }
            };
            getReq.onerror = () => reject(tx.error);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async remove(id: string): Promise<void> {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async count(status?: OutboxEntry['status']): Promise<number> {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = status ? store.index('status').count(status) : store.count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
};
