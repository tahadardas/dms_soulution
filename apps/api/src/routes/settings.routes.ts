import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SettingsService, SETTINGS_CATEGORIES, type SettingsCategory } from '../services/settingsService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS, type PermissionCode } from '../config/permissions';
import { PermissionService } from '../services/permissionService';
import { AppError, sendAppError } from '../errors/errorContract';

const READ_PERMISSIONS: Record<SettingsCategory, PermissionCode[]> = {
  business: [],
  theme: [],
  navigation: [],
  accounting: [],
  costing: [PERMISSIONS.ACC_VIEW_COA, PERMISSIONS.ACC_VIEW_REPORTS],
  inventory: [PERMISSIONS.INV_VIEW, PERMISSIONS.PRD_VIEW, PERMISSIONS.POS_SALE],
  pos: [PERMISSIONS.POS_SALE, PERMISSIONS.KDS_VIEW],
  printing: [
    PERMISSIONS.SET_MANAGE_PRINTERS,
    PERMISSIONS.PRINTING_MANAGE,
    PERMISSIONS.POS_SALE,
    PERMISSIONS.KDS_VIEW,
  ],
};

const WRITE_PERMISSIONS: Record<SettingsCategory, PermissionCode[]> = {
  business: [PERMISSIONS.SET_MANAGE_SETTINGS],
  accounting: [PERMISSIONS.SET_MANAGE_SETTINGS],
  costing: [PERMISSIONS.SET_MANAGE_SETTINGS],
  inventory: [PERMISSIONS.SET_MANAGE_SETTINGS],
  pos: [PERMISSIONS.SET_MANAGE_SETTINGS],
  theme: [PERMISSIONS.SET_MANAGE_SETTINGS],
  navigation: [PERMISSIONS.SET_MANAGE_SETTINGS],
  printing: [
    PERMISSIONS.SET_MANAGE_SETTINGS,
    PERMISSIONS.SET_MANAGE_PRINTERS,
    PERMISSIONS.PRINTING_MANAGE,
  ],
};

const parseCategory = (value: string): SettingsCategory => {
  if (!(SETTINGS_CATEGORIES as readonly string[]).includes(value)) {
    throw new AppError('SETTINGS_CATEGORY_NOT_FOUND', 404);
  }
  return value as SettingsCategory;
};

const hasCategoryAccess = (
  request: FastifyRequest,
  category: SettingsCategory,
  action: 'read' | 'write',
): boolean => {
  const user = request.user;
  if (!user) return false;
  const permissions = new PermissionService(getDB());
  if (permissions.hasPermission(user.userId, user.role, PERMISSIONS.SET_MANAGE_SETTINGS)) return true;
  const required = action === 'read' ? READ_PERMISSIONS[category] : WRITE_PERMISSIONS[category];
  return action === 'read' && required.length === 0
    ? true
    : permissions.hasAnyPermission(user.userId, user.role, required);
};

const authorizeCategory = (action: 'read' | 'write') => (
  async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  const category = parseCategory((request.params as { category: string }).category);
  if (!hasCategoryAccess(request, category, action)) {
    return sendAppError(reply, new AppError('SETTINGS_CATEGORY_FORBIDDEN', 403, { category, action }));
  }
});

export async function settingsRoutes(fastify: FastifyInstance) {
  const settingsService = new SettingsService(getDB());

  fastify.get('/settings/:category', {
    preHandler: [authenticate, authorizeCategory('read')],
  }, async (request) => {
    const category = parseCategory((request.params as { category: string }).category);
    return settingsService.getSettings(category);
  });

  fastify.get('/settings', {
    preHandler: [authenticate],
  }, async (request) => {
    const all = settingsService.getSettings('all') as Record<string, unknown>;
    return Object.fromEntries(
      SETTINGS_CATEGORIES
        .filter(category => hasCategoryAccess(request, category, 'read'))
        .map(category => [category, all[category] ?? null]),
    );
  });

  fastify.put('/settings/:category', {
    preHandler: [authenticate, authorizeCategory('write'), auditAction('Settings.Update')],
  }, async (request, reply) => {
    const category = parseCategory((request.params as { category: string }).category);
    try {
      settingsService.updateSettings(category, request.body, request.user!.userId);
      return { success: true };
    } catch (error) {
      if (error instanceof AppError) return sendAppError(reply, error);
      return sendAppError(reply, error, 422);
    }
  });

  fastify.get('/settings/:category/history', {
    preHandler: [authenticate, authorizeCategory('write')],
  }, async (request) => {
    const category = parseCategory((request.params as { category: string }).category);
    return settingsService.getHistory(category);
  });
}
