import type {
  ExprestoPlugin,
  ExtRequest,
  ExtResponse,
  ServiceStatus,
} from '../../../../src';

/**
 * Exercises `ctx.services.setStatus()` / `getStatus()` across the contract:
 *
 * - registers one lifecycle service and records the tracked status before
 *   and after each write via `calls`
 * - `statusOnSetup`: scoped write during setup
 * - `setStatusTwice`: second identical write must be a silent no-op
 * - `bogusStatus`: runtime write of an invalid status (typed away on purpose,
 *   the registry must reject it)
 * - `foreignName`: write against a service this plugin does not own
 * - `healthViaStatus`: service `health()` derives `ok` from the tracked
 *   status, so `/__health` flips when the plugin writes `failed`
 * - `flipRoute`: controller that writes `failed` at arbitrary runtime,
 *   proving setStatus is not bound to the setup phase
 */
const plugin: ExprestoPlugin = async ctx => {
  const calls = (ctx.options.calls as string[]) ?? [];
  const serviceName = (ctx.options.serviceName as string) ?? `${ctx.name}-service`;
  const statusOnSetup = ctx.options.statusOnSetup as ServiceStatus | undefined;
  const setStatusTwice = Boolean(ctx.options.setStatusTwice);
  const bogusStatus = Boolean(ctx.options.bogusStatus);
  const foreignName = ctx.options.foreignName as string | undefined;
  const healthViaStatus = Boolean(ctx.options.healthViaStatus);
  const flipRoute = ctx.options.flipRoute as string | undefined;
  const interject = ctx.options.interject as (() => void) | undefined;
  const readNames = ctx.options.readNames as string[] | undefined;

  const record = (label: string) => {
    calls.push(`${label}:${String(ctx.services.getStatus(serviceName))}`);
  };

  for (const readName of readNames ?? []) {
    calls.push(`read:${readName}:${String(ctx.services.getStatus(readName))}`);
  }

  const service: Record<string, unknown> = {
    close: () => {
      calls.push(`${serviceName}:close`);
    },
  };
  if (healthViaStatus) {
    service.health = () => ({
      ok: ctx.services.getStatus(serviceName) !== 'failed',
      detail: `tracked status: ${String(ctx.services.getStatus(serviceName))}`,
    });
  }

  ctx.registerService(serviceName, service);
  record('afterRegister');

  // Test seam: mutate the registry between registration and the status write
  // (instance replacement, deletion) to prove the scope predicate is live.
  if (interject) {
    interject();
  }

  if (statusOnSetup) {
    ctx.services.setStatus(serviceName, statusOnSetup);
    record('afterSetup');
    if (setStatusTwice) {
      ctx.services.setStatus(serviceName, statusOnSetup);
      record('afterSecondSetup');
    }
  }

  if (bogusStatus) {
    // Typed away deliberately: the compile-time contract forbids this, the
    // registry must reject it at runtime.
    ctx.services.setStatus(serviceName, 'bogus' as unknown as ServiceStatus);
  }

  if (foreignName) {
    ctx.services.setStatus(foreignName, 'ready');
  }

  if (flipRoute) {
    ctx.registerController({
      route: flipRoute,
      handlers: [
        {
          method: 'get',
          path: '/',
          secure: 'none',
          handler: (_req: ExtRequest, res: ExtResponse) => {
            ctx.services.setStatus(serviceName, 'failed');
            res.json({ status: ctx.services.getStatus(serviceName) });
          },
        },
      ],
    });
  }

  return () => {
    calls.push(`${ctx.name}:cleanup`);
  };
};

export default plugin;
