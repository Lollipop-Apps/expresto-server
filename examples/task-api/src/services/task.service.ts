import type { ServiceHealthResult } from 'expresto-server';

export interface Task {
  id: number;
  title: string;
  done: boolean;
  createdAt: string;
  completedAt?: string;
}

/**
 * Minimal in-memory task store.
 *
 * Registered as a lifecycle service in `server.ts`, so the framework calls
 * `shutdown()` during graceful shutdown (see docs/service-registry.md).
 */
export class TaskService {
  private nextId = 1;
  private readonly tasks = new Map<number, Task>();

  list(): Task[] {
    return [...this.tasks.values()];
  }

  create(title: string): Task {
    const task: Task = {
      id: this.nextId++,
      title,
      done: false,
      createdAt: new Date().toISOString(),
    };
    this.tasks.set(task.id, task);
    return task;
  }

  complete(id: number): Task | undefined {
    const task = this.tasks.get(id);
    if (!task) {
      return undefined;
    }
    task.done = true;
    task.completedAt = new Date().toISOString();
    return task;
  }

  /** Removes done tasks completed before the given cutoff. Returns the count. */
  archiveDoneBefore(cutoff: Date): number {
    let removed = 0;
    for (const [id, task] of this.tasks) {
      if (task.done && task.completedAt && new Date(task.completedAt) < cutoff) {
        this.tasks.delete(id);
        removed++;
      }
    }
    return removed;
  }

  /** Health surface picked up by ServiceRegistry.healthAll(). */
  health(): ServiceHealthResult {
    return { ok: true, detail: `${this.tasks.size} tasks in store` };
  }

  /** Lifecycle method picked up by ServiceRegistry.shutdownAll(). */
  async shutdown(): Promise<void> {
    this.tasks.clear();
  }
}
