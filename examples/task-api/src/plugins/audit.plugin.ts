import {
  ForbiddenError,
  LifecycleHook,
  type ControllerDefinition,
  type ExprestoPlugin,
  type ExtRequest,
  type ExtResponse,
} from 'expresto-server';

interface AuditEntry {
  at: string;
  mode: unknown;
  path: unknown;
  method: unknown;
  result: unknown;
}

interface AuthEvent {
  at: string;
  user: unknown;
  path: unknown;
  method: unknown;
}

/**
 * Example plugin (docs/plugin-system.md, docs/lifecycle-hooks.md):
 *
 * - registers security pipeline hooks:
 *     AFTER_AUTH       records every successful authentication (audit log)
 *     BEFORE_AUTHORIZE blocks requests carrying the `x-demo-block` header
 *                        (fail-closed demo rule, answers 403)
 * - subscribes to the framework's authorization decision events on the
 *   EventBus and keeps a bounded in-memory ring buffer of decisions
 * - exposes the buffers through an additional JWT-protected controller
 * - returns a cleanup function used on startup rollback
 */
const auditPlugin: ExprestoPlugin = ctx => {
  const maxEntries = Number(ctx.options.maxEntries ?? 20);
  const entries: AuditEntry[] = [];
  const authEvents: AuthEvent[] = [];

  const pushBounded = <T>(buffer: T[], item: T) => {
    buffer.push(item);
    if (buffer.length > maxEntries) {
      buffer.shift();
    }
  };

  // Security pipeline stage: runs after successful authentication on
  // secured routes; req.auth is set at this point (docs/security.md).
  ctx.hooks.on(LifecycleHook.AFTER_AUTH, hookCtx => {
    const req = hookCtx.request as { auth?: unknown; path?: string; method?: string } | undefined;
    pushBounded(authEvents, {
      at: new Date().toISOString(),
      user: req?.auth,
      path: req?.path,
      method: req?.method,
    });
  });

  // Security pipeline stage: runs before the final authorization decision
  // on every matched route. Throwing an HttpError blocks the request with
  // that status (fail-closed, see docs/lifecycle-hooks.md).
  ctx.hooks.on(LifecycleHook.BEFORE_AUTHORIZE, hookCtx => {
    const req = hookCtx.request as { headers?: Record<string, unknown> } | undefined;
    if (req?.headers?.['x-demo-block'] !== undefined) {
      throw new ForbiddenError('blocked by audit-plugin demo rule');
    }
  });

  const unsubscribe = ctx.eventBus.on('expresto-server.security.authorize', payload => {
    const p = payload as {
      ts: string;
      mode?: unknown;
      path?: unknown;
      method?: unknown;
      result?: unknown;
    };
    pushBounded(entries, {
      at: p.ts,
      mode: p.mode,
      path: p.path,
      method: p.method,
      result: p.result,
    });
  });

  const auditController: ControllerDefinition = {
    route: '/audit',
    handlers: [
      {
        method: 'get',
        path: '/recent',
        secure: 'jwt',
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json({ maxEntries, entries, authEvents });
        },
      },
    ],
  };
  ctx.registerController(auditController);

  ctx.logger.app.info(
    `[audit-plugin] tracking up to ${maxEntries} authorization decisions and authentications`
  );

  return () => {
    unsubscribe();
    entries.length = 0;
    authEvents.length = 0;
  };
};

// `export =` compiles to `module.exports = auditPlugin`, which is the shape
// the plugin loader expects from CommonJS plugin modules (a `default` export
// would end up double-wrapped via `exports.default`).
export = auditPlugin;
