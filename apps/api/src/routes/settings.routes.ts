import { FastifyInstance } from "fastify";
import { SettingsService } from "../services/settingsService";
import { getDB } from "../database";
import { authenticate } from "../middleware/auth";
import { requireAnyPermission } from "../middleware/rbac";
import { auditAction } from "../middleware/audit";
import { PERMISSIONS } from "../config/permissions";

export async function settingsRoutes(fastify: FastifyInstance) {
  const settingsService = new SettingsService(getDB());

  // The effective menu is still permission-filtered in the client. Every
  // authenticated user needs this non-sensitive presentation configuration.
  fastify.get(
    "/settings/navigation",
    {
      preHandler: [authenticate],
    },
    async () => {
      return settingsService.getSettings("navigation");
    },
  );

  fastify.put(
    "/settings/navigation",
    {
      preHandler: [
        authenticate,
        requireAnyPermission([PERMISSIONS.SET_MANAGE_SETTINGS]),
        auditAction("Settings.Navigation.Update"),
      ],
    },
    async (request, reply) => {
      const user = request.user;
      try {
        settingsService.updateSettings(
          "navigation",
          request.body,
          user!.userId,
        );
        return { success: true };
      } catch (error: any) {
        reply.status(400).send({ error: error.message });
      }
    },
  );

  fastify.get(
    "/settings/:category",
    {
      preHandler: [
        authenticate,
        requireAnyPermission([
          PERMISSIONS.SET_MANAGE_SETTINGS,
          PERMISSIONS.SET_MANAGE_PRINTERS,
          PERMISSIONS.POS_SALE,
          PERMISSIONS.ACC_VIEW_REPORTS,
          PERMISSIONS.ACC_VIEW_COA,
          PERMISSIONS.KDS_VIEW,
        ]),
      ],
    },
    async (request) => {
      const { category } = request.params as { category: string };
      return settingsService.getSettings(category);
    },
  );

  fastify.get(
    "/settings",
    {
      preHandler: [
        authenticate,
        requireAnyPermission([
          PERMISSIONS.SET_MANAGE_SETTINGS,
          PERMISSIONS.SET_MANAGE_PRINTERS,
          PERMISSIONS.POS_SALE,
          PERMISSIONS.ACC_VIEW_REPORTS,
          PERMISSIONS.ACC_VIEW_COA,
          PERMISSIONS.KDS_VIEW,
        ]),
      ],
    },
    async () => {
      return settingsService.getSettings("all");
    },
  );

  fastify.put(
    "/settings/:category",
    {
      preHandler: [
        authenticate,
        requireAnyPermission([
          PERMISSIONS.SET_MANAGE_SETTINGS,
          PERMISSIONS.SET_MANAGE_PRINTERS,
        ]),
        auditAction("Settings.Update"),
      ],
    },
    async (request, reply) => {
      const { category } = request.params as { category: string };
      const user = request.user;
      try {
        settingsService.updateSettings(category, request.body, user!.userId);
        return { success: true };
      } catch (error: any) {
        reply.status(400).send({ error: error.message });
      }
    },
  );

  fastify.get(
    "/settings/:category/history",
    {
      preHandler: [
        authenticate,
        requireAnyPermission([
          PERMISSIONS.SET_MANAGE_SETTINGS,
          PERMISSIONS.SET_MANAGE_PRINTERS,
        ]),
      ],
    },
    async (request) => {
      const { category } = request.params as { category: string };
      return settingsService.getHistory(category);
    },
  );
}
