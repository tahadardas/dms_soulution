import fs from 'fs';

export type UpdateChannel = 'stable' | 'beta';

export interface UpdatePolicy {
    enabled: boolean;
    reasonCode: 'READY' | 'NOT_WINDOWS' | 'DEVELOPMENT_BUILD' | 'DISABLED_BY_POLICY' | 'INVALID_FEED_URL' | 'PUBLISHER_NOT_VERIFIED';
    feedUrl: string | null;
    channel: UpdateChannel;
    publisherName: string | null;
}

export interface UpdatePolicyInput {
    platform: string;
    isPackaged: boolean;
    enabled?: string | boolean | null;
    feedUrl?: string | null;
    channel?: string | null;
    requiredPublisherName?: string | null;
    embeddedPublisherNames?: string[];
}

const isEnabled = (value: string | boolean | null | undefined): boolean => {
    if (typeof value === 'boolean') return value;
    return String(value || '').trim().toLowerCase() === 'true';
};

export const readEmbeddedPublisherNames = (configPath: string): string[] => {
    try {
        const content = fs.readFileSync(configPath, 'utf8');
        const names = new Set<string>();
        const inline = /^publisherName:\s*['"]?([^\r\n'"]+)['"]?\s*$/gmi;
        for (const match of content.matchAll(inline)) {
            const value = match[1]?.trim();
            if (value && value !== '|') names.add(value);
        }
        const block = /publisherName:\s*\r?\n((?:\s+-\s+[^\r\n]+\r?\n?)*)/i.exec(content)?.[1] || '';
        for (const line of block.split(/\r?\n/)) {
            const value = /^\s*-\s*['"]?(.+?)['"]?\s*$/.exec(line)?.[1]?.trim();
            if (value) names.add(value);
        }
        return [...names];
    } catch {
        return [];
    }
};

export const resolveUpdatePolicy = (input: UpdatePolicyInput): UpdatePolicy => {
    const channel: UpdateChannel = String(input.channel || '').trim().toLowerCase() === 'beta' ? 'beta' : 'stable';
    const disabled = (reasonCode: UpdatePolicy['reasonCode']): UpdatePolicy => ({
        enabled: false,
        reasonCode,
        feedUrl: null,
        channel,
        publisherName: null
    });

    if (input.platform !== 'win32') return disabled('NOT_WINDOWS');
    if (!input.isPackaged) return disabled('DEVELOPMENT_BUILD');
    if (!isEnabled(input.enabled)) return disabled('DISABLED_BY_POLICY');

    let feedUrl: URL;
    try {
        feedUrl = new URL(String(input.feedUrl || '').trim());
        if (feedUrl.protocol !== 'https:' || feedUrl.username || feedUrl.password) {
            return disabled('INVALID_FEED_URL');
        }
    } catch {
        return disabled('INVALID_FEED_URL');
    }

    const publisherName = String(input.requiredPublisherName || '').trim();
    const embeddedPublishers = input.embeddedPublisherNames || [];
    if (!publisherName || !embeddedPublishers.includes(publisherName)) {
        return disabled('PUBLISHER_NOT_VERIFIED');
    }

    return {
        enabled: true,
        reasonCode: 'READY',
        feedUrl: feedUrl.toString().replace(/\/$/, ''),
        channel,
        publisherName
    };
};
