import path from 'node:path';
import { resolveClusterRuntimeInfo } from '../cluster/context';
import { createEventPayload } from '../events';
import type { HookContext } from '../hooks';
import { SchedulerService } from './scheduler-service';
import type {
  SchedulerConfig,
  SchedulerJobConfig,
  SchedulerLockProvider,
  SchedulerModule,
} from './types';

function isSchedulerModule(value: unknown): value is SchedulerModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'run' in value &&
    typeof value.run === 'function'
  );
}

function isSchedulerLockProvider(value: unknown): value is SchedulerLockProvider {
  return (
    typeof value === 'object' &&
    value !== null &&
    'isLeader' in value &&
    typeof (value as { isLeader?: unknown }).isLeader === 'function'
  );
}

function serializeError(err: unknown): { name?: string; message: string; stack?: string } {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
    };
  }

  return { message: String(err) };
}

function getSchedulerConfig(ctx: HookContext): SchedulerConfig | undefined {
  return ctx.config.scheduler;
}

async function resolveSchedulerModule(
  ctx: HookContext,
  cfg: SchedulerJobConfig
): Promise<SchedulerModule> {
  if (ctx.services.has(cfg.module)) {
    const service = ctx.services.get<unknown>(cfg.module);
    if (isSchedulerModule(service)) {
      return service;
    }
  }

  const specifier = path.isAbsolute(cfg.module) ? cfg.module : path.resolve(cfg.module);
  const mod = await import(/* @vite-ignore */ specifier);
  const job = mod.default ?? mod;

  if (!isSchedulerModule(job)) {
    throw new Error(`[Scheduler] module "${cfg.module}" does not export a valid SchedulerModule`);
  }

  return job;
}

/**
 * Lock-/Leader-Contract-Auflösung (docs/scheduler.md → "Lock / Leader Contract"):
 * gleicher Auflösungsweg wie Job-Module — erst ServiceRegistry-Key, dann Modulpfad.
 */
async function resolveSchedulerLockProvider(
  ctx: HookContext,
  key: string
): Promise<SchedulerLockProvider> {
  if (ctx.services.has(key)) {
    const service = ctx.services.get<unknown>(key);
    if (!isSchedulerLockProvider(service)) {
      throw new Error(
        `[Scheduler] lockProvider service "${key}" does not implement the SchedulerLockProvider contract`
      );
    }
    return service;
  }

  const specifier = path.isAbsolute(key) ? key : path.resolve(key);
  const mod = await import(/* @vite-ignore */ specifier);
  const provider = mod.default ?? mod;

  if (!isSchedulerLockProvider(provider)) {
    throw new Error(
      `[Scheduler] lockProvider module "${key}" does not export a valid SchedulerLockProvider`
    );
  }

  return provider;
}

export async function startScheduler(ctx: HookContext): Promise<void> {
  const schedCfg = getSchedulerConfig(ctx);
  const eventBus = ctx.eventBus;

  if (!schedCfg?.enabled) {
    eventBus?.emit(
      'expresto-server.scheduler.disabled',
      createEventPayload('scheduler-runtime', { reason: 'config_disabled' })
    );
    ctx.logger.app.info('[Scheduler] disabled');
    return;
  }

  if (ctx.services.has('scheduler')) {
    ctx.logger.app.warn(
      '[Scheduler] startup skipped because a scheduler service is already registered'
    );
    return;
  }

  const clusterInfo = resolveClusterRuntimeInfo(ctx.config);
  if (clusterInfo.configured) {
    if (schedCfg.mode === 'standalone') {
      const err = new Error('[Scheduler] standalone mode is not allowed with cluster enabled');
      eventBus?.emit(
        'expresto-server.scheduler.startup_error',
        createEventPayload('scheduler-runtime', {
          reason: 'standalone_with_cluster',
          mode: schedCfg.mode,
          error: serializeError(err),
        })
      );
      throw err;
    }

    if (!clusterInfo.active) {
      ctx.logger.app.warn(
        '[Scheduler] disabled until the clustered CLI bootstrap activates worker ownership'
      );
      eventBus?.emit(
        'expresto-server.scheduler.disabled',
        createEventPayload('scheduler-runtime', { reason: 'cluster_bootstrap_required' })
      );
      return;
    }

    if (!clusterInfo.schedulerLeader) {
      ctx.logger.app.info('[Scheduler] disabled on non-leader cluster worker');
      eventBus?.emit(
        'expresto-server.scheduler.disabled',
        createEventPayload('scheduler-runtime', {
          reason: 'cluster_worker_non_leader',
          workerId: clusterInfo.workerId,
          workerOrdinal: clusterInfo.workerOrdinal,
        })
      );
      return;
    }
  }

  eventBus?.emit(
    'expresto-server.scheduler.starting',
    createEventPayload('scheduler-runtime', {
      mode: schedCfg.mode ?? 'attached',
      clusterWorkerId: clusterInfo.active ? clusterInfo.workerId : undefined,
      schedulerLeader: clusterInfo.schedulerLeader,
    })
  );

  let leaderCheck: (() => Promise<boolean> | boolean) | undefined;
  if (schedCfg.lockProvider) {
    let provider: SchedulerLockProvider;
    try {
      provider = await resolveSchedulerLockProvider(ctx, schedCfg.lockProvider);
    } catch (err) {
      eventBus?.emit(
        'expresto-server.scheduler.startup_error',
        createEventPayload('scheduler-runtime', {
          reason: 'lock_provider_unresolved',
          mode: schedCfg.mode ?? 'attached',
          lockProvider: schedCfg.lockProvider,
          error: serializeError(err),
        })
      );
      throw err;
    }
    ctx.logger.app.info(
      `[Scheduler] lock provider "${provider.id ?? schedCfg.lockProvider}" resolved for leaderOnly jobs`
    );
    leaderCheck = () => provider.isLeader();
  }

  const scheduler = new SchedulerService(schedCfg, ctx, { leaderCheck });
  ctx.services.set('scheduler', scheduler);

  try {
    await scheduler.init((_name: string, cfg: SchedulerJobConfig) =>
      resolveSchedulerModule(ctx, cfg)
    );
  } catch (err) {
    ctx.services.delete('scheduler');
    eventBus?.emit(
      'expresto-server.scheduler.startup_error',
      createEventPayload('scheduler-runtime', {
        reason: 'initialization_failed',
        mode: schedCfg.mode ?? 'attached',
        error: serializeError(err),
      })
    );
    throw err;
  }
}

export async function stopScheduler(ctx: HookContext): Promise<void> {
  if (!ctx.services.has('scheduler')) {
    return;
  }

  const eventBus = ctx.eventBus;
  const scheduler = ctx.services.get<SchedulerService>('scheduler');

  eventBus?.emit('expresto-server.scheduler.stopping', createEventPayload('scheduler-runtime'));
  ctx.logger.app.info('[Scheduler] shutting down...');
  await scheduler.shutdown();
  ctx.services.delete('scheduler');
}
