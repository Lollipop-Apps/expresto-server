import log4js from 'log4js';

export interface AppLogger {
  app: log4js.Logger;
  access: log4js.Logger;
}

export function getLogger(): AppLogger {
  return {
    app: log4js.getLogger('application'),
    access: log4js.getLogger('access'),
  };
}

/**
 * Structured log fields emitted as deterministic JSON in the application
 * log (JSON layout). The four operational fields are first-class; any other
 * JSON-serialisable values may be added freely.
 */
export interface LogFields {
  /** Correlates every log line of one request/socket lifecycle (EXPSTO-6). */
  requestId?: string;
  /** Logical service name, sourced from `log.service` when configured. */
  service?: string;
  /** Subsystem that emitted the line, e.g. 'http', 'websocket', 'framework'. */
  module?: string;
  /** Elapsed time in milliseconds, rounded to two decimals. */
  duration?: number;
  /** Additional free-form JSON-serialisable fields. */
  [key: string]: unknown;
}

/**
 * Thin additive wrapper around a log4js logger that emits every line as a
 * single structured object: `{ message, ...fields }` with keys sorted
 * alphabetically, so output is byte-stable for the same inputs. Undefined
 * fields are dropped. The underlying log4js level semantics apply unchanged.
 */
export interface StructuredLogger {
  trace(message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  fatal(message: string, fields?: LogFields): void;
  /** Derives a logger that merges `defaults` into every emitted line. */
  child(defaults: LogFields): StructuredLogger;
  /** The wrapped log4js logger for legacy call sites. */
  readonly raw: log4js.Logger;
}

const STRUCTURED_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

type StructuredLevel = (typeof STRUCTURED_LEVELS)[number];

function mergeFieldLayers(layers: LogFields[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

/** Builds the deterministic payload: sorted keys, `message` always present. */
export function buildStructuredPayload(
  message: string,
  merged: Record<string, unknown>
): Record<string, unknown> {
  const all: Record<string, unknown> = { ...merged, message };
  const payload: Record<string, unknown> = {};
  for (const key of Object.keys(all).sort()) {
    payload[key] = all[key];
  }
  return payload;
}

function createStructuredLoggerWithLayers(
  logger: log4js.Logger,
  layers: LogFields[]
): StructuredLogger {
  const emit = (level: StructuredLevel, message: string, fields?: LogFields): void => {
    const merged = mergeFieldLayers(fields === undefined ? layers : [...layers, fields]);
    const payload = buildStructuredPayload(message, merged);
    // log4js passes a single object argument through as logEvent.data, which
    // the JSON layout serialises as structured fields.
    (logger[level] as (arg: unknown) => void)(payload);
  };

  const structured = {} as Record<Exclude<keyof StructuredLogger, 'raw'>, unknown>;
  for (const level of STRUCTURED_LEVELS) {
    structured[level] = (message: string, fields?: LogFields) => emit(level, message, fields);
  }
  structured.child = (defaults: LogFields) => createStructuredLoggerWithLayers(logger, [
    ...layers,
    defaults,
  ]);
  Object.defineProperty(structured, 'raw', { get: () => logger });

  return structured as StructuredLogger;
}

/**
 * Wraps a log4js logger with the structured-fields API (EXPSTO-6).
 * `defaults` are merged into every line; per-call fields win over defaults.
 */
export function createStructuredLogger(
  logger: log4js.Logger,
  defaults?: LogFields
): StructuredLogger {
  return createStructuredLoggerWithLayers(logger, defaults === undefined ? [] : [defaults]);
}
