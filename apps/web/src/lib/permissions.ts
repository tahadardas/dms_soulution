import * as __shared from '@dms/shared';

export const PERMISSIONS = __shared.PERMISSIONS;
export const ROLE_PRESETS = __shared.ROLE_PRESETS;
export type PermissionCode = (typeof __shared.PERMISSIONS)[keyof typeof __shared.PERMISSIONS];
