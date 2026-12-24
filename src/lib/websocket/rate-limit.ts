import type { Socket } from 'socket.io';

/**
 * Rate limiting primitives used by the WebSocketManager.
 *
 * Two independent limit dimensions share one fixed time window:
 * - concurrent authenticated connections per client IP
 * - incoming messages per socket (per fixed window)
 *
 * Both trackers are plain in-memory structures on purpose: WebSocket support
 * runs single-process (`websocket.enabled` together with `cluster.enabled`
 * is rejected at startup), so there is no cross-worker state to synchronize.
 */

export interface RateLimitDecision {
  /** Whether the probed connection/message is within the configured limit. */
  allowed: boolean;
  /** Count including this probe (admitted connections or window messages). */
  count: number;
}

export interface MessageWindowDecision extends RateLimitDecision {
  /**
   * True only on the first breach inside the current window. The
   * `expresto-server.websocket.ratelimited` event is edge-triggered with
   * this flag so a dropping socket cannot amplify load onto the EventBus.
   */
  firstBreach: boolean;
}

/**
 * Counts active authenticated connections per client IP.
 *
 * The manager admits a socket in the handshake middleware (check + count in
 * one step, so bursts cannot overshoot) and releases it in the socket's
 * `disconnect` handler.
 */
export class IpConnectionTracker {
  private readonly byIp = new Map<string, Set<string>>();

  /**
   * Checks the limit for `ip` and, when allowed, records `socketId` as an
   * active connection. Rejected attempts never touch the counters.
   */
  tryAdmit(ip: string, socketId: string, max: number): RateLimitDecision {
    const active = this.byIp.get(ip);
    const count = (active?.size ?? 0) + 1;
    if (count > max) {
      return { allowed: false, count };
    }
    if (!active) {
      this.byIp.set(ip, new Set([socketId]));
    } else {
      active.add(socketId);
    }
    return { allowed: true, count };
  }

  /** Removes a previously admitted socket. */
  release(ip: string, socketId: string): void {
    const active = this.byIp.get(ip);
    if (!active) {
      return;
    }
    active.delete(socketId);
    if (active.size === 0) {
      this.byIp.delete(ip);
    }
  }

  /** Introspection for tests and diagnostics. */
  activeConnections(ip: string): number {
    return this.byIp.get(ip)?.size ?? 0;
  }
}

/**
 * Fixed-window message counter for a single socket.
 *
 * The window starts with the first counted message and resets once
 * `windowMs` have elapsed since the window start. Reserved lifecycle events
 * are not counted (the manager filters them before calling into here).
 */
export class MessageWindow {
  private readonly windowMs: number;
  private readonly now: () => number;
  private windowStart: number;
  private count = 0;
  private notified = false;

  constructor(windowMs: number, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
    this.windowStart = this.now();
  }

  /** Registers one incoming message and evaluates it against `max`. */
  registerMessage(max: number): MessageWindowDecision {
    const now = this.now();
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.count = 0;
      this.notified = false;
    }
    this.count += 1;
    if (this.count <= max) {
      return { allowed: true, count: this.count, firstBreach: false };
    }
    const firstBreach = !this.notified;
    this.notified = true;
    return { allowed: false, count: this.count, firstBreach };
  }

  /** Introspection for tests and diagnostics. */
  currentCount(): number {
    return this.count;
  }
}

/**
 * Named proxy-trust groups, mirroring the express proxy-trust vocabulary.
 * Operators may reference these by name instead of spelling out CIDRs.
 */
export const NAMED_PROXY_GROUPS: Readonly<Record<string, readonly string[]>> = {
  loopback: ['127.0.0.0/8', '::1'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
  private: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

/** Predicate built by {@link parseProxyTrust}: is this address a trusted proxy? */
export type ProxyTrust = (address: string) => boolean;

/**
 * Normalizes an address for bucket keys and trust matching: trims, drops any
 * IPv6 zone id, unmaps IPv4-mapped IPv6 (`::ffff:a.b.c.d` -> `a.b.c.d`) and
 * lowercases. Normalization is display-neutral: the socket address itself is
 * returned as-is apart from this canonicalization.
 */
export function normalizeIp(raw: string): string {
  let ip = raw.trim();
  const zone = ip.indexOf('%');
  if (zone >= 0) {
    ip = ip.slice(0, zone);
  }
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const rest = ip.slice(7);
    if (rest.includes('.')) {
      return rest.toLowerCase();
    }
  }
  return ip.toLowerCase();
}

function parseIpv4Bytes(ip: string): number[] | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return undefined;
  }
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const value = Number(part);
    if (value > 255) {
      return undefined;
    }
    bytes.push(value);
  }
  return bytes;
}

function parseIpv6Bytes(ip: string): number[] | undefined {
  if (!ip.includes(':')) {
    return undefined;
  }
  const doubleColon = ip.split('::');
  if (doubleColon.length > 2) {
    return undefined;
  }
  const parseSide = (side: string): number[] | undefined => {
    if (side.length === 0) {
      return [];
    }
    const groups = side.split(':');
    const words: number[] = [];
    for (const group of groups) {
      if (group.includes('.')) {
        const v4 = parseIpv4Bytes(group);
        if (!v4) {
          return undefined;
        }
        words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(group)) {
          return undefined;
        }
        words.push(parseInt(group, 16));
      }
    }
    return words;
  };
  const head = parseSide(doubleColon[0]);
  const tail = doubleColon.length === 2 ? parseSide(doubleColon[1]) : undefined;
  if (!head || !tail) {
    return undefined;
  }
  let words: number[];
  if (doubleColon.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) {
      return undefined;
    }
    words = [...head, ...new Array<number>(fill).fill(0), ...tail];
  } else {
    if (head.length !== 8) {
      return undefined;
    }
    words = head;
  }
  const bytes: number[] = [];
  for (const word of words) {
    bytes.push(word >> 8, word & 0xff);
  }
  return bytes;
}

function parseAddressBytes(ip: string): { family: 4 | 6; bytes: number[] } | undefined {
  const v4 = parseIpv4Bytes(ip);
  if (v4) {
    return { family: 4, bytes: v4 };
  }
  const v6 = parseIpv6Bytes(ip);
  if (v6) {
    return { family: 6, bytes: v6 };
  }
  return undefined;
}

function prefixMatcher(baseIp: string, prefix: number): ProxyTrust | undefined {
  const base = parseAddressBytes(baseIp);
  if (!base) {
    return undefined;
  }
  if (prefix < 0 || prefix > base.bytes.length * 8) {
    return undefined;
  }
  const fullBytes = Math.floor(prefix / 8);
  const restBits = prefix % 8;
  return (address: string): boolean => {
    const candidate = normalizeIp(address);
    const parsed = parseAddressBytes(candidate);
    if (!parsed || parsed.family !== base.family) {
      return false;
    }
    for (let i = 0; i < fullBytes; i++) {
      if (parsed.bytes[i] !== base.bytes[i]) {
        return false;
      }
    }
    if (restBits === 0) {
      return true;
    }
    const mask = (0xff << (8 - restBits)) & 0xff;
    return (parsed.bytes[fullBytes] & mask) === (base.bytes[fullBytes] & mask);
  };
}

/**
 * Compiles the `websocket.rateLimit.trustProxy` opt-in list into a predicate.
 *
 * Accepted entries: named groups (`loopback`, `linklocal`, `private`), exact
 * IPv4/IPv6 addresses and CIDR networks. A boolean is deliberately not
 * representable here (the schema rejects it): trusting "every" peer defeats
 * the bucket entirely, so operators must name their proxies. Throws on any
 * malformed entry - a broken trust list is a misconfiguration and must abort
 * startup, not silently ignore the header.
 */
function compileEntries(entries: readonly string[]): ProxyTrust[] {
  const matchers: ProxyTrust[] = [];
  for (const rawEntry of entries) {
    const entry = normalizeIp(rawEntry);
    if (entry.length === 0) {
      throw new Error(
        'websocket.rateLimit.trustProxy: empty entry (expected an IP, a CIDR, or one of: loopback, linklocal, private).'
      );
    }
    const group = Object.prototype.hasOwnProperty.call(NAMED_PROXY_GROUPS, entry)
      ? NAMED_PROXY_GROUPS[entry]
      : undefined;
    if (group) {
      matchers.push(...compileEntries(group));
      continue;
    }
    const slash = entry.indexOf('/');
    const baseIp = slash >= 0 ? entry.slice(0, slash) : entry;
    const normalized = normalizeIp(baseIp);
    if (slash >= 0) {
      const prefixText = entry.slice(slash + 1);
      if (!/^\d{1,3}$/.test(prefixText)) {
        throw new Error(`websocket.rateLimit.trustProxy: invalid CIDR prefix in '${rawEntry}'.`);
      }
      const matcher = prefixMatcher(normalized, Number(prefixText));
      if (!matcher) {
        throw new Error(`websocket.rateLimit.trustProxy: invalid CIDR entry '${rawEntry}'.`);
      }
      matchers.push(matcher);
      continue;
    }
    if (!parseAddressBytes(normalized)) {
      throw new Error(
        `websocket.rateLimit.trustProxy: invalid entry '${rawEntry}' (expected an IP, a CIDR, or one of: loopback, linklocal, private).`
      );
    }
    matchers.push((address: string): boolean => normalizeIp(address) === normalized);
  }
  return matchers;
}

/**
 * Compiles the `websocket.rateLimit.trustProxy` opt-in list into a predicate.
 *
 * Accepted entries: named groups (`loopback`, `linklocal`, `private`), exact
 * IPv4/IPv6 addresses and CIDR networks. A boolean is deliberately not
 * representable here (the schema rejects it): trusting "every" peer defeats
 * the bucket entirely, so operators must name their proxies. Throws on any
 * malformed entry - a broken trust list is a misconfiguration and must abort
 * startup, not silently ignore the header.
 */
export function parseProxyTrust(entries: readonly string[]): ProxyTrust {
  const matchers = compileEntries(entries);
  return (address: string): boolean => matchers.some(matcher => matcher(address));
}

/**
 * Resolves the bucket key (client IP) for a handshake.
 *
 * Default (no trust list): the socket's own address. `x-forwarded-for` is
 * client-written and spoofable, so it never influences the bucket unless the
 * operator opted in via `websocket.rateLimit.trustProxy` (EXPSTO-HARDEN F4).
 *
 * With a trust list, the proxy-addr algorithm applies: the XFF chain is
 * walked right-to-left starting from the direct socket peer, and the first
 * address that is *not* a configured trusted proxy wins. The header is
 * ignored entirely when the direct peer is not trusted - a spoofed XFF only
 * reaches the bucket if it arrived through a named proxy. If every hop in
 * the chain is trusted, the leftmost claim is used.
 */
export function resolveClientIp(socket: Socket, trust?: ProxyTrust): string {
  const rawAddress = socket.handshake?.address;
  const socketAddress =
    typeof rawAddress === 'string' && rawAddress.trim().length > 0
      ? normalizeIp(rawAddress)
      : 'unknown';
  if (!trust) {
    return socketAddress;
  }
  const raw = socket.handshake?.headers?.['x-forwarded-for'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string' || first.trim().length === 0) {
    return socketAddress;
  }
  const chain = first
    .split(',')
    .map(entry => normalizeIp(entry))
    .filter(entry => entry.length > 0);
  if (chain.length === 0) {
    return socketAddress;
  }
  const full = [...chain, socketAddress];
  let index = full.length - 1;
  while (index > 0 && trust(full[index])) {
    index--;
  }
  const candidate = full[index];
  return trust(candidate) ? full[0] : candidate;
}
