const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i;
const INTERNAL_COMMAND_DETAIL = /(?:Command failed:|powershell\.exe|Start-Process|ParameterBindingException|FullyQualifiedErrorId|CategoryInfo\s*:)/i;

export const formatLanSetupError = (cause: unknown, fallback: string): string => {
    const raw = cause instanceof Error
        ? cause.message
        : typeof cause === 'object' && cause && 'message' in cause
            ? String((cause as { message?: unknown }).message || '')
            : String(cause || '');
    const cleaned = raw.replace(IPC_ERROR_PREFIX, '').trim();
    if (!cleaned || INTERNAL_COMMAND_DETAIL.test(cleaned)) return fallback;
    return cleaned;
};
