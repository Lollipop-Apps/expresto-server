import type { HookContext, SchedulerModule } from 'expresto-server';
import type { TaskService } from '../services/task.service';

/**
 * Scheduler job module (docs/scheduler.md).
 *
 * Loaded through `scheduler.jobs.archive.module`; `options` come from the
 * same config entry. The job context is the standard framework HookContext.
 */
const archiveJob: SchedulerModule = {
  id: 'archive',
  async run(ctx: HookContext, options?: Record<string, unknown>): Promise<void> {
    const maxAgeMinutes = Number(options?.maxAgeMinutes ?? 60);
    const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000);
    const tasks = ctx.services.get<TaskService>('tasks');
    if (!tasks) {
      ctx.logger.app.warn('[archive-job] tasks service not registered yet, skipping');
      return;
    }
    const removed = tasks.archiveDoneBefore(cutoff);
    if (removed > 0) {
      ctx.logger.app.info(`[archive-job] removed ${removed} archived task(s)`);
    }
  },
};

// `export =` compiles to `module.exports = archiveJob` — the shape the
// scheduler's module loader expects from CommonJS job modules.
export = archiveJob;
