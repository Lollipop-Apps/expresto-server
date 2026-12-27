import type { ExprestoPlugin } from '../../../../src';
import { serviceStatusState } from '../plugin-state';

/**
 * Registers a lifecycle service with a `health()` probe and marks it ready
 * through `ctx.services.setStatus()` (EXPSTO-RP2 setStatus passthrough).
 *
 * The health probe reflects `serviceStatusState.connected`, and the plugin
 * hands its service-status access out through the shared state so tests can
 * simulate a background reconnect failure at runtime: flip the flag, mark
 * the service `failed`, and watch `/__health` go 503.
 */
const plugin: ExprestoPlugin = async ctx => {
  ctx.registerService('statusReporter', {
    health: () => ({
      ok: serviceStatusState.connected,
      detail: serviceStatusState.connected ? 'connection up' : 'connection lost',
    }),
    close: () => {
      serviceStatusState.calls.push('statusReporter:close');
    },
  });

  serviceStatusState.setStatus = (name, status) => ctx.services.setStatus(name, status);
  serviceStatusState.getStatus = name => ctx.services.getStatus(name);

  // Readiness is real here: the fixture "connection" is up at setup time.
  ctx.services.setStatus('statusReporter', 'ready');

  return () => {
    serviceStatusState.calls.push('statusReporter:cleanup');
  };
};

export default plugin;
