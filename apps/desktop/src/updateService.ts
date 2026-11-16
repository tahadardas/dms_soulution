import { NsisUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { UpdatePolicy } from './updatePolicy';

export type UpdateLifecycleStatus =
    | 'DISABLED'
    | 'IDLE'
    | 'CHECKING'
    | 'UP_TO_DATE'
    | 'AVAILABLE'
    | 'DOWNLOADING'
    | 'DOWNLOADED'
    | 'INSTALLING'
    | 'BLOCKED'
    | 'ERROR';

export interface UpdateServiceState {
    status: UpdateLifecycleStatus;
    enabled: boolean;
    reasonCode: string;
    currentVersion: string;
    availableVersion: string | null;
    channel: 'stable' | 'beta';
    progressPercent: number | null;
    messageCode: string | null;
    checkedAt: string | null;
    backupPath: string | null;
}

export interface UpdatePreflightResult {
    safe: boolean;
    blockers: string[];
}

export interface UpdateServiceDependencies {
    currentVersion: string;
    policy: UpdatePolicy;
    notify: (state: UpdateServiceState) => void;
    preflight: () => Promise<UpdatePreflightResult>;
    createBackup: () => Promise<string | null>;
}

const safeErrorCode = (error: unknown): string => {
    const value = error instanceof Error ? error.message : String(error || '');
    if (/signature|publisher|certificate/i.test(value)) return 'UPDATE_SIGNATURE_INVALID';
    if (/sha512|checksum|integrity/i.test(value)) return 'UPDATE_INTEGRITY_FAILED';
    if (/ENOTFOUND|ECONN|network|timeout|fetch/i.test(value)) return 'UPDATE_NETWORK_ERROR';
    return 'UPDATE_CHECK_FAILED';
};

export class UpdateService {
    private readonly updater: NsisUpdater | null;
    private state: UpdateServiceState;

    constructor(private readonly dependencies: UpdateServiceDependencies) {
        const { policy, currentVersion } = dependencies;
        this.state = {
            status: policy.enabled ? 'IDLE' : 'DISABLED',
            enabled: policy.enabled,
            reasonCode: policy.reasonCode,
            currentVersion,
            availableVersion: null,
            channel: policy.channel,
            progressPercent: null,
            messageCode: policy.enabled ? null : policy.reasonCode,
            checkedAt: null,
            backupPath: null
        };

        if (!policy.enabled || !policy.feedUrl) {
            this.updater = null;
            return;
        }

        this.updater = new NsisUpdater({
            provider: 'generic',
            url: policy.feedUrl,
            channel: policy.channel
        });
        this.updater.autoDownload = false;
        this.updater.autoInstallOnAppQuit = false;
        this.updater.allowDowngrade = false;
        this.updater.allowPrerelease = policy.channel === 'beta';
        this.bindEvents();
    }

    getState(): UpdateServiceState {
        return { ...this.state };
    }

    private update(patch: Partial<UpdateServiceState>): UpdateServiceState {
        this.state = { ...this.state, ...patch };
        this.dependencies.notify(this.getState());
        return this.getState();
    }

    private bindEvents(): void {
        if (!this.updater) return;
        this.updater.on('checking-for-update', () => this.update({ status: 'CHECKING', messageCode: null }));
        this.updater.on('update-available', (info: UpdateInfo) => this.update({
            status: 'AVAILABLE',
            availableVersion: info.version,
            messageCode: 'UPDATE_AVAILABLE',
            checkedAt: new Date().toISOString()
        }));
        this.updater.on('update-not-available', () => this.update({
            status: 'UP_TO_DATE',
            availableVersion: null,
            messageCode: 'UP_TO_DATE',
            checkedAt: new Date().toISOString()
        }));
        this.updater.on('download-progress', (progress: ProgressInfo) => this.update({
            status: 'DOWNLOADING',
            progressPercent: Math.max(0, Math.min(100, Number(progress.percent || 0))),
            messageCode: 'UPDATE_DOWNLOADING'
        }));
        this.updater.on('update-downloaded', (info: UpdateInfo) => this.update({
            status: 'DOWNLOADED',
            availableVersion: info.version,
            progressPercent: 100,
            messageCode: 'UPDATE_READY_TO_INSTALL'
        }));
        this.updater.on('error', (error: Error) => this.update({
            status: 'ERROR',
            messageCode: safeErrorCode(error),
            checkedAt: new Date().toISOString()
        }));
    }

    async check(): Promise<UpdateServiceState> {
        if (!this.updater) return this.getState();
        this.update({ status: 'CHECKING', messageCode: null, progressPercent: null });
        try {
            const result = await this.updater.checkForUpdates();
            if (!result?.isUpdateAvailable) {
                return this.update({
                    status: 'UP_TO_DATE',
                    availableVersion: null,
                    checkedAt: new Date().toISOString(),
                    messageCode: 'UP_TO_DATE'
                });
            }
            return this.update({
                status: 'AVAILABLE',
                availableVersion: result.updateInfo.version,
                checkedAt: new Date().toISOString(),
                messageCode: 'UPDATE_AVAILABLE'
            });
        } catch (error) {
            return this.update({
                status: 'ERROR',
                checkedAt: new Date().toISOString(),
                messageCode: safeErrorCode(error)
            });
        }
    }

    async download(): Promise<UpdateServiceState> {
        if (!this.updater || this.state.status !== 'AVAILABLE') return this.getState();
        this.update({ status: 'DOWNLOADING', progressPercent: 0, messageCode: 'UPDATE_DOWNLOADING' });
        try {
            await this.updater.downloadUpdate();
            return this.getState();
        } catch (error) {
            return this.update({ status: 'ERROR', messageCode: safeErrorCode(error) });
        }
    }

    async install(): Promise<UpdateServiceState> {
        if (!this.updater || this.state.status !== 'DOWNLOADED') return this.getState();
        const preflight = await this.dependencies.preflight();
        if (!preflight.safe) {
            return this.update({
                status: 'BLOCKED',
                reasonCode: preflight.blockers.join(','),
                messageCode: 'UPDATE_DEFERRED_ACTIVE_WORK'
            });
        }
        try {
            const backupPath = await this.dependencies.createBackup();
            this.update({ status: 'INSTALLING', backupPath, messageCode: 'UPDATE_INSTALLING' });
            this.updater.quitAndInstall(false, true);
            return this.getState();
        } catch {
            return this.update({ status: 'ERROR', messageCode: 'UPDATE_BACKUP_FAILED' });
        }
    }
}
