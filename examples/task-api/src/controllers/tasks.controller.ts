import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';
import type { TaskService } from '../services/task.service';

/**
 * JWT-protected task routes (`secure: 'jwt'`).
 *
 * Framework services are reachable through `req.app.locals`
 * (`services`, `eventBus`, `config`), see docs/request-lifecycle.md.
 *
 * Authoring style: factory function with dependency injection
 * (docs/controllers.md, "Handler Authoring Styles").
 */
function tasksController(): ControllerDefinition {
  return {
    route: '/tasks',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: 'jwt',
        handler: (req: ExtRequest, res: ExtResponse) => {
          const services = (req.app.locals as { services: { get<T>(n: string): T } }).services;
          const tasks = services.get<TaskService>('tasks').list();
          res.json({ tasks });
        },
      },
      {
        method: 'post',
        path: '/',
        secure: 'jwt',
        handler: (req: ExtRequest, res: ExtResponse) => {
          const title = (req.body as { title?: unknown } | undefined)?.title;
          if (typeof title !== 'string' || title.trim().length === 0) {
            res.status(400).json({ error: 'title (non-empty string) is required' });
            return;
          }
          const locals = req.app.locals as {
            services: { get<T>(n: string): T };
            eventBus: { emit(event: string, payload: unknown): void };
          };
          const task = locals.services.get<TaskService>('tasks').create(title.trim());

          // App-level event; server.ts relays it to all WebSocket clients.
          locals.eventBus.emit('task-api.task.created', { task });
          res.status(201).json({ task });
        },
      },
      {
        method: 'post',
        path: '/:id/complete',
        secure: 'jwt',
        handler: (req: ExtRequest, res: ExtResponse) => {
          const locals = req.app.locals as {
            services: { get<T>(n: string): T };
            eventBus: { emit(event: string, payload: unknown): void };
          };
          const task = locals.services
            .get<TaskService>('tasks')
            .complete(Number(req.params.id));
          if (!task) {
            res.status(404).json({ error: 'task not found' });
            return;
          }
          locals.eventBus.emit('task-api.task.completed', { task });
          res.json({ task });
        },
      },
    ],
  };
}

// `export =` (not `export default`): the loader reads `.default` of the
// imported module, which for compiled CommonJS must be `module.exports`
// itself. See docs/controllers.md ("Module export shape").
export = tasksController();
