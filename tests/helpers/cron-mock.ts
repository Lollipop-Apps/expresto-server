import { vi } from 'vitest';

export type ScheduledCallback = () => void | Promise<void>;

// node-cron >= 4.6 liefert ein echtes, eingefrorenes ESM-Namespace-Objekt.
// `vi.spyOn(namespace, 'schedule')` wirft dort "Module namespace is not
// configurable in ESM". Die Scheduler-Tests mocken das Modul deshalb pro
// Test-File mit `vi.mock('node-cron', ...)` (hoisted) und teilen sich die
// fake-Task-Erzeugung ueber dieses Helper.
//
// Aufruf im Test-File:
//   const { cronSchedule } = vi.hoisted(() => ({ cronSchedule: vi.fn() }));
//   vi.mock('node-cron', () => ({
//     __esModule: true,
//     default: { schedule: cronSchedule },
//     schedule: cronSchedule,
//   }));
//   ...
//   stubCronSchedule(cronSchedule, callbacks);   // in installCronMock
//   cronSchedule.mockReset();                    // im afterEach
export function stubCronSchedule(
  schedule: ReturnType<typeof vi.fn>,
  callbacks: ScheduledCallback[]
): void {
  schedule.mockImplementation(((_expression: unknown, cb: unknown) => {
    callbacks.push(cb as ScheduledCallback);
    return {
      start: vi.fn(),
      stop: vi.fn(),
      destroy: vi.fn(),
      getStatus: vi.fn(() => 'scheduled'),
      now: vi.fn(),
      addCallback: vi.fn(),
    };
  }) as never);
}
