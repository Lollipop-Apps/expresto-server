import type { ServiceStatus } from '../../../src';

export const pluginTestState = {
  loadOrder: [] as string[],
  startupHooks: [] as string[],
  emittedEvents: [] as string[],
  cleanup: [] as string[],
  serviceShutdowns: [] as string[],
};

export function resetPluginTestState(): void {
  pluginTestState.loadOrder.length = 0;
  pluginTestState.startupHooks.length = 0;
  pluginTestState.emittedEvents.length = 0;
  pluginTestState.cleanup.length = 0;
  pluginTestState.serviceShutdowns.length = 0;
}

/**
 * Shared state for the service-status fixture plugin
 * (tests/plugins/plugin-service-status.test.ts): the plugin hands its
 * `ctx.services` access out through this object so tests can simulate
 * runtime status updates from outside the setup boundary.
 */
export const serviceStatusState = {
  /** Mirrors the fixture service's `health()` probe result. */
  connected: true,
  calls: [] as string[],
  setStatus: null as ((name: string, status: ServiceStatus) => void) | null,
  getStatus: null as ((name: string) => ServiceStatus | undefined) | null,
};

export function resetServiceStatusState(): void {
  serviceStatusState.connected = true;
  serviceStatusState.calls.length = 0;
  serviceStatusState.setStatus = null;
  serviceStatusState.getStatus = null;
}
