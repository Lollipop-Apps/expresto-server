import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { StructuredLogger } from './logger';

/**
 * Request-id propagation and request-completion logging (EXPSTO-6).
 *
 * The middleware resolves one requestId per HTTP request (client-supplied
 * `x-request-id` header or a generated UUID), exposes it on the request,
 * echoes it back as a response header and logs exactly one structured
 * completion line with the request duration. See docs/request-lifecycle.md.
 */

/** Header name used to carry the request id in and out of the service. */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Upper bound for accepted client-supplied ids (header-abuse protection). */
export const MAX_REQUEST_ID_LENGTH = 200;

/** Allowlist for client-supplied ids: drops control/unsafe characters. */
const UNSAFE_REQUEST_ID_CHARS = /[^A-Za-z0-9._~:@/+=-]/g;

/**
 * Sanitises and caps a client-supplied requestId without generating one.
 * Returns `undefined` when nothing usable remains. Shared by the HTTP
 * middleware and the WebSocket handshake so both correlation surfaces
 * normalise identically (allowlist + {@link MAX_REQUEST_ID_LENGTH}).
 */
export function sanitizeRequestId(
  headerValue: string | string[] | undefined
): string | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof raw !== 'string') {
    return undefined;
  }
  const sanitized = raw
    .trim()
    .replace(UNSAFE_REQUEST_ID_CHARS, '')
    .slice(0, MAX_REQUEST_ID_LENGTH);
  return sanitized.length > 0 ? sanitized : undefined;
}

/**
 * Resolves the effective requestId: sanitised client header value when
 * usable, otherwise a freshly generated UUID.
 */
export function resolveRequestId(headerValue: string | string[] | undefined): string {
  return sanitizeRequestId(headerValue) ?? randomUUID();
}

/** Express request augmented by the framework request-context middleware. */
export interface RequestWithId extends Request {
  requestId?: string;
}

/**
 * Public accessor for controllers and middleware: the requestId the
 * framework resolved for this request (undefined before the middleware ran).
 */
export function getRequestId(req: Request): string | undefined {
  return (req as RequestWithId).requestId;
}

export interface RequestContextOptions {
  /** Structured logger receiving the completion line (module defaults apply). */
  logger: StructuredLogger;
}

/**
 * Framework middleware, mounted first in the chain so every request (and
 * every later middleware, controller and the error handler) sees the id.
 */
export function requestContextMiddleware(options: RequestContextOptions): RequestHandler {
  return (req, res, next) => {
    const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
    (req as RequestWithId).requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);

    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      options.logger.info('request completed', {
        requestId,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        duration: Math.round(durationMs * 100) / 100,
      });
    });

    next();
  };
}
