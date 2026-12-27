import { updateRouteMetrics } from './monitoring';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import type { ExtHandler, SecurityMode } from './types';
import type { AppLogger } from './logger';
import type { SecurityProvider, RouteSecurityMeta } from './security';
import { RouteRegistry } from './routing/route-registry';

export type HttpMethod = 'get' | 'post' | 'put' | 'delete' | 'patch' | 'options';

/**
 * Extensions that look like JavaScript modules but are never loaded by the
 * file-based controller discovery (supported: `.js` and `.ts`). Skipping them
 * silently made authors debug "controller not mounted" forever, so they now
 * get an explicit warning (EXPSTO-RP2 Randbefund B). See docs/controllers.md.
 */
const IGNORED_JS_MODULE_EXTENSIONS = ['.mjs', '.cjs', '.mts', '.cts'];

export type ControllerRouteInfo = {
  method: HttpMethod;
  path: string; // relative handler.path (ohne controller.route)
  fullPath: string; // contextRoot + controller.route + handler.path
  secure: 'basic' | 'jwt' | 'none';
  controller: string; // Dateiname
};

export interface ControllerHandler {
  method: HttpMethod;
  path: string;
  handler: ExtHandler;
  secure?: SecurityMode;
  middlewares?: ExtHandler[];
}

export interface ControllerDefinition {
  route: string;
  handlers: ControllerHandler[];
}

export interface RegisteredControllerDefinition {
  source: string;
  controller: ControllerDefinition;
}

interface AdvancedController {
  route: string;
  init: (
    router: express.Router,
    logger: AppLogger,
    security: SecurityProvider
  ) => void | Promise<void>;
}

type ControllerModule = ControllerDefinition | AdvancedController;

/**
 * Lädt Controller-Module und registriert deren Routen.
 */
export class ControllerLoader {
  private readonly routeRegistry = new RouteRegistry();
  private readonly registered: ControllerRouteInfo[] = [];

  constructor(
    private readonly controllerPath: string,
    private readonly logger: AppLogger,
    private readonly security: SecurityProvider
  ) {}

  private isControllerModuleFile(file: string): boolean {
    return ['.js', '.ts'].includes(path.extname(file));
  }

  /**
   * Warns about JS-module-looking files the discovery skips on purpose, so a
   * `.mjs` controller fails loudly instead of silently never mounting.
   */
  private warnOnIgnoredModule(file: string): void {
    if (!IGNORED_JS_MODULE_EXTENSIONS.includes(path.extname(file))) {
      return;
    }
    this.logger.app.warn(
      `Ignoring controller candidate '${file}': only '.js' and '.ts' files are loaded ` +
        `from controllersPath; rename the file or register its routes explicitly.`
    );
  }

  private isAdvancedController(mod: ControllerModule): mod is AdvancedController {
    return 'init' in mod;
  }

  private isSimpleController(mod: ControllerModule): mod is ControllerDefinition {
    return 'handlers' in mod;
  }

  private resolveSecurityMode(mode?: SecurityMode): 'basic' | 'jwt' | 'none' {
    if (mode === 'basic') {
      return 'basic';
    }
    if (mode === 'jwt' || mode === true) {
      return 'jwt';
    }
    return 'none';
  }

  private registerSimpleRoute(
    router: express.Router,
    contextRoot: string,
    controllerRoute: string,
    file: string,
    handler: ControllerHandler
  ): void {
    const method = handler.method.toLowerCase() as HttpMethod;
    const fullPath = path.posix.join(contextRoot, controllerRoute, handler.path);
    const secure = this.resolveSecurityMode(handler.secure);
    const args: ExtHandler[] = [...(handler.middlewares ?? [])];
    const meta: RouteSecurityMeta = {
      mode: secure,
      controller: file,
      fullPath,
      handlerPath: handler.path,
      method,
    };

    args.push(this.security.createMiddleware(meta), handler.handler);
    router[method](handler.path, ...args);

    this.registered.push({
      method,
      path: handler.path,
      fullPath,
      secure,
      controller: file,
    });

    this.routeRegistry.register({
      method,
      path: fullPath,
      secure,
      source: file,
    });
  }

  private async initializeController(
    mod: ControllerModule,
    router: express.Router,
    contextRoot: string,
    file: string
  ): Promise<void> {
    if (this.isAdvancedController(mod)) {
      await mod.init(router, this.logger, this.security);
      return;
    }

    if (this.isSimpleController(mod)) {
      for (const handler of mod.handlers) {
        this.registerSimpleRoute(router, contextRoot, mod.route, file, handler);
      }
      return;
    }

    throw new Error('Controller must export either "init()" or "handlers[]".');
  }

  private async mountController(
    app: express.Application,
    contextRoot: string,
    file: string,
    mod: ControllerModule
  ): Promise<void> {
    const router = express.Router();

    await this.initializeController(mod, router, contextRoot, file);

    app.use(path.posix.join(contextRoot, mod.route), router);
    this.logger.app.info(`Controller mounted at ${contextRoot}${mod.route}`);
  }

  private async loadControllerModule(
    app: express.Application,
    contextRoot: string,
    fullPath: string,
    file: string
  ): Promise<void> {
    const controllerFile = path.join(fullPath, file);
    this.logger.app.debug(`Loading controller: ${file}`);

    try {
      const mod = (await import(controllerFile)).default as ControllerModule;
      await this.mountController(app, contextRoot, file, mod);
    } catch (err) {
      this.logger.app.error(`Failed to load controller ${file}:`, err);
    }
  }

  private async loadRegisteredController(
    app: express.Application,
    contextRoot: string,
    registered: RegisteredControllerDefinition
  ): Promise<void> {
    this.logger.app.debug(`Loading registered controller: ${registered.source}`);
    await this.mountController(app, contextRoot, registered.source, registered.controller);
  }

  private finalizeRouteRegistration(): void {
    const conflicts = this.routeRegistry.detectConflicts();
    for (const msg of conflicts) {
      this.logger.app.warn(`[RouteRegistry] ${msg}`);
    }

    const routeInfos = this.routeRegistry.getRoutes().map(route => ({
      method: route.method,
      secure: route.secure,
    }));
    updateRouteMetrics(routeInfos, conflicts.length);

    if (this.logger.app.isDebugEnabled()) {
      this.logger.app.debug('[RouteRegistry] Registered Routes:');
      for (const route of this.routeRegistry.getSorted()) {
        this.logger.app.debug(`  [${route.method.toUpperCase()}] ${route.path} (${route.secure})`);
      }
    }
  }

  async load(
    app: express.Application,
    contextRoot: string,
    additionalControllers: RegisteredControllerDefinition[] = []
  ): Promise<void> {
    const fullPath = path.resolve(this.controllerPath);

    try {
      const files = await fs.readdir(fullPath);

      for (const file of files) {
        if (!this.isControllerModuleFile(file)) {
          this.warnOnIgnoredModule(file);
          continue;
        }

        await this.loadControllerModule(app, contextRoot, fullPath, file); // NOSONAR - controllers must load in deterministic order
      }

      for (const registered of additionalControllers) {
        await this.loadRegisteredController(app, contextRoot, registered); // NOSONAR - controllers must load in deterministic order
      }

      this.finalizeRouteRegistration();
    } catch (err) {
      this.logger.app.error('Failed to load controllers:', err);
      throw err;
    }
  }

  /** Für /__routes Endpoint */
  getRegisteredRoutes(): ControllerRouteInfo[] {
    return [...this.registered];
  }
}
