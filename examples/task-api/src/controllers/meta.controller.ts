import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';

/**
 * Public service metadata (`secure: false` — no authentication).
 * Handy as a liveness probe and as the example's smoke-check entry point.
 */
const metaController: ControllerDefinition = {
  route: '/meta',
  handlers: [
    {
      method: 'get',
      path: '/',
      secure: false,
      handler: (_req: ExtRequest, res: ExtResponse) => {
        res.json({
          name: 'expresto-example-task-api',
          description: 'Reference app: controllers, auth, scheduler, plugin, WebSocket',
        });
      },
    },
  ],
};

export = metaController; // CJS shape, see tasks.controller.ts
