import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppConfig, PluginConfig } from '../config';
import type { ControllerDefinition, RegisteredControllerDefinition } from '../controller-loader';
import type { EventHandler, StableEventBus } from '../events';
import type { HookContext, HookManager, LifecycleHook } from '../hooks';
import type { AppLogger } from '../logger';
import type {
  ServiceRegisterOptions,
  ServiceRegistry,
  ServiceStatus,
} from '../services/service-registry';

type HookCallback = (ctx: HookContext) => void | Promise<void>;
type PluginEventSubscription = {
  event: string;
  handler: EventHandler<unknown>;
};
type PluginHookRegistration = {
  hook: LifecycleHook;
  callback: HookCallback;
};
type PluginServiceRegistration = {
  name: string;
  instance: unknown;
};
type LoadedPlugin = {
  name: string;
  cleanup?: ExprestoPluginCleanup;
  controllers: RegisteredControllerDefinition[];
  eventSubscriptions: PluginEventSubscription[];
  hookRegistrations: PluginHookRegistration[];
  serviceRegistrations: PluginServiceRegistration[];
};

export interface PluginHookAccess {
  on(hook: LifecycleHook, callback: HookCallback): void;
  off(hook: LifecycleHook, callback: HookCallback): void;
}

export interface PluginServiceAccess {
  get<T>(name: string): T;
  has(name: string): boolean;
  list(): string[];
  /**
   * Current lifecycle status of a lifecycle service, `undefined` for plain
   * `set()` entries and unknown names. Reads are global (same visibility as
   * `/__services`); writes via `setStatus()` are scoped to own registrations.
   */
  getStatus(name: string): ServiceStatus | undefined;
  /**
   * Assign a lifecycle status to a service this plugin registered via
   * `registerService()`. Throws for foreign or stale names; the registry
   * validates status and lifecycle membership.
   */
  setStatus(name: string, status: ServiceStatus): void;
}

export interface ExprestoPluginContext {
  /**
   * Human-readable plugin name resolved from `plugins[].name` or `plugins[].module`.
   */
  name: string;

  /**
   * Opaque plugin-specific options from the matching `plugins[]` config entry.
   */
  options: Record<string, unknown>;

  /**
   * Full runtime config after validation.
   */
  config: AppConfig;

  /**
   * Shared framework logger bundle.
   */
  logger: AppLogger;

  /**
   * Stable event bus contract exposed to plugins.
   */
  eventBus: StableEventBus;

  /**
   * Service lookup helpers. Reads are global; `setStatus()` writes are scoped
   * to services this plugin registered via `registerService()`. New services
   * are registered through `registerService()` so startup rollback can remain
   * deterministic.
   */
  services: PluginServiceAccess;

  /**
   * Lifecycle hook helpers. Registrations are tracked and removed automatically
   * when startup rollback is required.
   */
  hooks: PluginHookAccess;

  /**
   * Register a named service owned by this plugin.
   *
   * The optional `options` are passed through to `ServiceRegistry.register()`;
   * use `{ dependsOn: [...] }` to declare startup dependencies. Unknown targets
   * and cycles fail startup (fail-closed) and trigger plugin rollback.
   */
  registerService<T>(name: string, instance: T, options?: ServiceRegisterOptions): T;

  /**
   * Register a controller using the stable simple controller contract.
   */
  registerController(controller: ControllerDefinition): void;
}

export type ExprestoPluginCleanup = () => void | Promise<void>;

export type ExprestoPluginSetupResult =
  | void
  | ExprestoPluginCleanup
  | {
      cleanup?: ExprestoPluginCleanup;
    };

export type ExprestoPlugin = (
  ctx: ExprestoPluginContext
) => ExprestoPluginSetupResult | Promise<ExprestoPluginSetupResult>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getPluginName(plugin: PluginConfig): string {
  return plugin.name?.trim() || plugin.module;
}

function extractPluginCleanup(
  pluginName: string,
  result: ExprestoPluginSetupResult
): ExprestoPluginCleanup | undefined {
  if (typeof result === 'function') {
    return result;
  }

  if (result === undefined) {
    return undefined;
  }

  if (
    isRecord(result) &&
    (!('cleanup' in result) ||
      result.cleanup === undefined ||
      typeof result.cleanup === 'function')
  ) {
    return result.cleanup as ExprestoPluginCleanup | undefined;
  }

  throw new Error(
    `Plugin '${pluginName}' returned an unsupported setup result. Return nothing, a cleanup function, or an object with { cleanup }.`
  );
}

function assertControllerDefinition(pluginName: string, controller: ControllerDefinition): void {
  if (!controller || typeof controller.route !== 'string' || !controller.route.startsWith('/')) {
    throw new Error(`Plugin '${pluginName}' registered a controller without a valid route.`);
  }

  if (!Array.isArray(controller.handlers) || controller.handlers.length === 0) {
    throw new Error(`Plugin '${pluginName}' registered controller '${controller.route}' without handlers.`);
  }
}

type ShutdownableService = {
  shutdown?: () => void | Promise<void>;
  close?: () => void | Promise<void>;
};

function isShutdownableService(instance: unknown): instance is ShutdownableService {
  return typeof instance === 'object' && instance !== null;
}

async function shutdownServiceInstance(
  name: string,
  instance: unknown,
  logger: AppLogger
): Promise<void> {
  if (isShutdownableService(instance)) {
    if (typeof instance.shutdown === 'function') {
      await instance.shutdown();
      return;
    }
    if (typeof instance.close === 'function') {
      await instance.close();
      return;
    }
  }

  logger.app.warn(`Service '${name}' does not have shutdown or close method.`);
}

export class PluginRuntime {
  private readonly registeredControllers: RegisteredControllerDefinition[] = [];
  private readonly loadedPlugins: LoadedPlugin[] = [];

  constructor(
    private readonly config: AppConfig,
    private readonly configDirectory: string,
    private readonly logger: AppLogger,
    private readonly eventBus: StableEventBus,
    private readonly hookManager: HookManager,
    private readonly services: ServiceRegistry
  ) {}

  getRegisteredControllers(): RegisteredControllerDefinition[] {
    return [...this.registeredControllers];
  }

  async loadConfiguredPlugins(): Promise<void> {
    for (const plugin of this.config.plugins ?? []) {
      if (plugin.enabled === false) {
        continue;
      }

      await this.loadPlugin(plugin); // NOSONAR - plugins must load in configured order
    }
  }

  async rollbackLoadedPlugins(): Promise<void> {
    for (const plugin of [...this.loadedPlugins].reverse()) {
      await this.rollbackPlugin(plugin); // NOSONAR - rollback must run in reverse load order
    }

    this.loadedPlugins.length = 0;
  }

  private async loadPlugin(pluginConfig: PluginConfig): Promise<void> {
    const name = getPluginName(pluginConfig);
    this.logger.app.info(`Loading plugin '${name}'`);

    const mod = await this.importPluginModule(pluginConfig.module);
    const setup = this.resolvePluginSetup(name, mod);
    const loadedPlugin: LoadedPlugin = {
      name,
      controllers: [],
      eventSubscriptions: [],
      hookRegistrations: [],
      serviceRegistrations: [],
    };

    const ctx = this.createPluginContext(pluginConfig, loadedPlugin);
    this.loadedPlugins.push(loadedPlugin);
    const result = await setup(ctx);
    loadedPlugin.cleanup = extractPluginCleanup(name, result);

    this.logger.app.info(`Plugin '${name}' loaded`);
  }

  private async rollbackPlugin(plugin: LoadedPlugin): Promise<void> {
    this.logger.app.warn(`Rolling back plugin '${plugin.name}'`);

    if (typeof plugin.cleanup === 'function') {
      try {
        await plugin.cleanup();
      } catch (error) {
        this.logger.app.error(`Plugin '${plugin.name}' cleanup failed`, error);
      }
    }

    for (const { hook, callback } of [...plugin.hookRegistrations].reverse()) {
      this.hookManager.off(hook, callback);
    }

    for (const { event, handler } of [...plugin.eventSubscriptions].reverse()) {
      this.eventBus.off(event, handler);
    }

    if (plugin.controllers.length > 0) {
      const controllersToRemove = new Set(plugin.controllers);
      const remainingControllers = this.registeredControllers.filter(
        controller => !controllersToRemove.has(controller)
      );
      this.registeredControllers.length = 0;
      this.registeredControllers.push(...remainingControllers);
    }

    for (const { name, instance } of [...plugin.serviceRegistrations].reverse()) {
      try {
        if (this.services.has(name) && this.services.get(name) === instance) {
          await shutdownServiceInstance(name, instance, this.logger); // NOSONAR - reverse registration order
          this.services.delete(name);
        }
      } catch (error) {
        this.logger.app.error(`Failed to roll back plugin service '${name}'`, error);
      }
    }
  }

  private createPluginContext(
    pluginConfig: PluginConfig,
    plugin: LoadedPlugin
  ): ExprestoPluginContext {
    // Scope predicate: a write may only target a name this plugin registered
    // AND that still resolves to the exact instance it registered. The
    // instance identity is not decoration: it closes the window where an own
    // name was deleted (rollback) and re-registered by foreign hands.
    const isOwnRegistration = (name: string): boolean =>
      this.services.has(name) &&
      plugin.serviceRegistrations.some(
        reg => reg.name === name && this.services.get(name) === reg.instance
      );

    const services: PluginServiceAccess = {
      get: name => this.services.get(name),
      has: name => this.services.has(name),
      list: () => this.services.list(),
      getStatus: name => this.services.getStatus(name),
      setStatus: (name, status) => {
        if (!isOwnRegistration(name) && this.services.has(name)) {
          // Fail-closed guardrail: every lifecycle service that exists but
          // is not an own live registration (foreign plugin, app, or own
          // name whose instance was replaced) is rejected here. Plain `set()`
          // entries the plugin never registered are delegated on purpose so
          // the registry keeps producing its proven "added via set()" error;
          // unknown names fall through to the registry's "not found." as well.
          const trackedOwnName = plugin.serviceRegistrations.some(
            reg => reg.name === name
          );
          if (trackedOwnName || this.services.getStatus(name) !== undefined) {
            throw new Error(
              `Service '${name}' is not registered by plugin '${plugin.name}'.`
            );
          }
        }
        // Validation, events and no-op semantics stay entirely in the registry.
        this.services.setStatus(name, status);
      },
    };

    const hooks: PluginHookAccess = {
      on: (hook, callback) => {
        plugin.hookRegistrations.push({ hook, callback });
        this.hookManager.on(hook, callback);
      },
      off: (hook, callback) => {
        this.hookManager.off(hook, callback);
        const index = plugin.hookRegistrations.findIndex(
          registration => registration.hook === hook && registration.callback === callback
        );
        if (index >= 0) {
          plugin.hookRegistrations.splice(index, 1);
        }
      },
    };

    const trackedEventBus: StableEventBus = {
      on: <T = unknown>(event: string, handler: EventHandler<T>) => {
        plugin.eventSubscriptions.push({ event, handler: handler as EventHandler<unknown> });
        this.eventBus.on(event, handler);
        return () => trackedEventBus.off(event, handler);
      },
      off: <T = unknown>(event: string, handler: EventHandler<T>) => {
        this.eventBus.off(event, handler);
        const index = plugin.eventSubscriptions.findIndex(
          subscription =>
            subscription.event === event &&
            subscription.handler === (handler as EventHandler<unknown>)
        );
        if (index >= 0) {
          plugin.eventSubscriptions.splice(index, 1);
        }
      },
      emit: (event, payload) => {
        this.eventBus.emit(event, payload);
      },
      emitAsync: (event, payload) => this.eventBus.emitAsync(event, payload),
    };

    return {
      name: plugin.name,
      options: pluginConfig.options ?? {},
      config: this.config,
      logger: this.logger,
      eventBus: trackedEventBus,
      services,
      hooks,
      registerService: (name, instance, options) => {
        this.services.register(name, instance, options);
        plugin.serviceRegistrations.push({ name, instance });
        return instance;
      },
      registerController: controller => {
        assertControllerDefinition(plugin.name, controller);
        const source = `plugin:${plugin.name}`;
        const registeredController = { source, controller };
        plugin.controllers.push(registeredController);
        this.registeredControllers.push(registeredController);
      },
    };
  }

  private resolvePluginSetup(pluginName: string, mod: unknown): ExprestoPlugin {
    const candidate = isRecord(mod) && 'default' in mod ? mod.default : mod;

    if (typeof candidate !== 'function') {
      throw new TypeError(`Plugin '${pluginName}' must default export a setup function.`);
    }

    return candidate as ExprestoPlugin;
  }

  private async importPluginModule(specifier: string): Promise<unknown> {
    if (path.isAbsolute(specifier) || specifier.startsWith('.')) {
      const resolvedPath = path.resolve(this.configDirectory, specifier);
      return import(pathToFileURL(resolvedPath).href);
    }

    return import(specifier);
  }
}
