import type {
  ControllerDefinition,
  ExtRequest,
  ExtResponse,
  ServiceRegistry,
} from 'expresto-server';

/**
 * Public service metadata (`secure: false`, no authentication).
 * Handy as a liveness probe and as the example's smoke-check entry point.
 * Also exposes the ServiceRegistry lifecycle snapshot (startup order,
 * statuses, aggregated health) so smoke checks can verify it over HTTP.
 *
 * Authoring style: named function reference
 * (docs/controllers.md, "Handler Authoring Styles"). `async` because it
 * awaits the ServiceRegistry; sync handlers stay sync (see "Sync vs. Async
 * Handlers").
 */
async function readMeta(req: ExtRequest, res: ExtResponse): Promise<void> {
  const services = req.app.locals.services as ServiceRegistry | undefined;
  const payload: Record<string, unknown> = {
    name: 'expresto-example-task-api',
    description: 'Reference app: controllers, auth, scheduler, plugin, WebSocket, service lifecycle',
  };
  if (services) {
    payload.services = {
      startupOrder: services.resolveStartupOrder(),
      statuses: Object.fromEntries(
        services.listStatuses().map(info => [info.name, info.status])
      ),
      health: await services.healthAll(),
    };
  }
  res.json(payload);
}

const metaController: ControllerDefinition = {
  route: '/meta',
  handlers: [
    {
      method: 'get',
      path: '/',
      secure: false,
      handler: readMeta,
    },
  ],
};

export = metaController; // CJS shape, see tasks.controller.ts
