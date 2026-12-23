import type { SchedulerLockProvider } from '../../src/lib/scheduler/types';

/**
 * Fixture lock provider for scheduler lock tests, resolved through the
 * module-path branch of the lock-provider contract. Leader status is driven
 * by FIXTURE_LEADER so tests can flip leadership deterministically.
 */
const fixtureLockProvider: SchedulerLockProvider = {
  id: 'fixture-lock',
  isLeader: () => process.env.FIXTURE_LEADER === '1',
};

export = fixtureLockProvider;
