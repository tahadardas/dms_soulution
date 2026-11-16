import path from 'path';

type StorageEnvironment = {
    [key: string]: string | undefined;
    DMS_UPLOADS_DIR?: string;
    DMS_BACKUP_DIR?: string;
};

function resolveOverride(value: string | undefined, fallback: string): string {
    if (!value?.trim()) return path.resolve(fallback);
    return path.isAbsolute(value) ? path.normalize(value) : path.resolve(process.cwd(), value);
}

export function resolveUploadsDirectory(env: StorageEnvironment = process.env): string {
    const developmentFallback = path.resolve(__dirname, '..', '..', '..', '..', 'data', 'uploads');
    return resolveOverride(env.DMS_UPLOADS_DIR, developmentFallback);
}

export function resolveBackupDirectory(
    fallback: string,
    env: StorageEnvironment = process.env
): string {
    return resolveOverride(env.DMS_BACKUP_DIR, fallback);
}
