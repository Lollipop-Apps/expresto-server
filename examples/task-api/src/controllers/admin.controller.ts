import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';
import type { TaskService } from '../services/task.service';

/**
 * Basic-Auth protected stats route (`secure: 'basic'`).
 *
 * Credentials come from `auth.basic.users` in middleware.config.json.
 *
 * Authoring style: class with method references
 * (docs/controllers.md, "Handler Authoring Styles"). The arrow class fields
 * keep `this` bound, so `stats` is safe to pass by reference; a plain method
 * would need an explicit bind. Sync by design: nothing to await
 * (docs/controllers.md, "Sync vs. Async Handlers").
 */
class AdminController {
  stats = (req: ExtRequest, res: ExtResponse): void => {
    const services = (req.app.locals as { services: { get<T>(n: string): T } }).services;
    const tasks = services.get<TaskService>('tasks').list();
    res.json({
      total: tasks.length,
      open: tasks.filter(t => !t.done).length,
      done: tasks.filter(t => t.done).length,
    });
  };
}

const admin = new AdminController();

const adminController: ControllerDefinition = {
  route: '/admin',
  handlers: [
    {
      method: 'get',
      path: '/stats',
      secure: 'basic',
      handler: admin.stats,
    },
  ],
};

export = adminController; // CJS shape, see tasks.controller.ts
