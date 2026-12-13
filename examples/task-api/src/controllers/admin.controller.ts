import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';
import type { TaskService } from '../services/task.service';

/**
 * Basic-Auth protected stats route (`secure: 'basic'`).
 *
 * Credentials come from `auth.basic.users` in middleware.config.json.
 */
const adminController: ControllerDefinition = {
  route: '/admin',
  handlers: [
    {
      method: 'get',
      path: '/stats',
      secure: 'basic',
      handler: (req: ExtRequest, res: ExtResponse) => {
        const services = (req.app.locals as { services: { get<T>(n: string): T } }).services;
        const tasks = services.get<TaskService>('tasks').list();
        res.json({
          total: tasks.length,
          open: tasks.filter(t => !t.done).length,
          done: tasks.filter(t => t.done).length,
        });
      },
    },
  ],
};

export = adminController; // CJS shape, see tasks.controller.ts
