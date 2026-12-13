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
