import type { ExprestoPlugin, ServiceStatus } from '../../../../src';

// Must compile clean: the full ServiceStatus vocabulary passes through and
// getStatus returns `ServiceStatus | undefined`.
export const setup: ExprestoPlugin = ctx => {
  ctx.registerService('a', { close: () => {} });
  const current: ServiceStatus | undefined = ctx.services.getStatus('a');
  if (current !== 'ready') {
    ctx.services.setStatus('a', 'ready');
  }
  ctx.services.setStatus('a', 'failed');
};
