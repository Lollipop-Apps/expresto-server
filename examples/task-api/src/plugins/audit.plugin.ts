import type {
  ControllerDefinition,
  ExprestoPlugin,
  ExtRequest,
  ExtResponse,
} from 'expresto-server';

interface AuditEntry {
  at: string;
  mode: unknown;
  path: unknown;
  method: unknown;
  allowed: unknown;
}

/**
 * Example plugin (docs/plugin-system.md):
 *
 * - subscribes to the framework's authorization events on the EventBus
 * - keeps a bounded in-memory ring buffer of recent decisions
 * - exposes them through an additional JWT-protected controller
 * - returns a cleanup function used on startup rollback
 */
const auditPlugin: ExprestoPlugin = ctx => {
  const maxEntries = Number(ctx.options.maxEntries ?? 20);
  const entries: AuditEntry[] = [];

  const unsubscribe = ctx.eventBus.on('expresto-server.security.authorize', payload => {
    const p = payload as {
      ts: string;
      mode?: unknown;
      path?: unknown;
      method?: unknown;
      allowed?: unknown;
    };
    entries.push({ at: p.ts, mode: p.mode, path: p.path, method: p.method, allowed: p.allowed });
    if (entries.length > maxEntries) {
      entries.shift();
    }
  });

  const auditController: ControllerDefinition = {
    route: '/audit',
    handlers: [
      {
        method: 'get',
        path: '/recent',
        secure: 'jwt',
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json({ maxEntries, entries });
        },
      },
    ],
  };
  ctx.registerController(auditController);

  ctx.logger.app.info(`[audit-plugin] tracking up to ${maxEntries} authorization decisions`);

  return () => {
    unsubscribe();
    entries.length = 0;
  };
};

// `export =` compiles to `module.exports = auditPlugin`, which is the shape
// the plugin loader expects from CommonJS plugin modules (a `default` export
// would end up double-wrapped via `exports.default`).
export = auditPlugin;
