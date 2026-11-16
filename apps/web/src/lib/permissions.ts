import * as __shared from '@dms/shared';

export const PERMISSIONS = __shared.PERMISSIONS;
export const ROLE_PRESETS = __shared.ROLE_PRESETS;
export const ARABIC_PERMISSION_LABELS = __shared.ARABIC_PERMISSION_LABELS;
export const ARABIC_ROLE_LABELS = __shared.ARABIC_ROLE_LABELS;
export const ARABIC_ROLE_DESCRIPTIONS = __shared.ARABIC_ROLE_DESCRIPTIONS;
export type PermissionCode = (typeof __shared.PERMISSIONS)[keyof typeof __shared.PERMISSIONS];
