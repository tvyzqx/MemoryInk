import { BlockList, isIP } from 'node:net';

// ============================================
// Auth configuration (MEMORYINK_AUTH & friends)
// ============================================

export type AuthMode = 'none' | 'token' | 'proxy';

export interface AuthConfig {
  mode: AuthMode;
  /** Header carrying the user name in proxy mode (lower case) */
  proxyHeader: string;
  /** Raw list of trusted proxy addresses/CIDRs */
  trustedProxies: string[];
  /** Matcher for trustedProxies */
  isTrustedProxy: (address: string | undefined) => boolean;
  /** Allowed CORS origins; empty = same origin only (plus localhost in dev) */
  corsOrigins: string[];
  /** Allow any http://localhost:* / 127.0.0.1:* origin (development without CORS_ORIGINS) */
  allowLocalhostOrigins: boolean;
  /** Session cookie `Secure` flag; 'auto' = only when the request came in via HTTPS */
  cookieSecure: boolean | 'auto';
  /** Max. login attempts per IP and minute */
  loginRateLimit: number;
  /** Max. uploads (images, export upload packages) per user and minute */
  uploadRateLimit: number;
  /** Login lifetime in days, extended on every use (SESSION_MAX_AGE_DAYS, default 365) */
  sessionMaxAgeDays: number;
}

export class AuthConfigError extends Error {}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Build a matcher for a list of IPs and CIDRs ("10.0.0.0/8", "::1", "127.0.0.1") */
export function compileAddressList(entries: string[]): (address: string | undefined) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [addr, prefix] = entry.split('/', 2) as [string, string | undefined];
    const family = isIP(addr);
    if (!family) throw new AuthConfigError(`Ungültige Adresse in MEMORYINK_TRUSTED_PROXIES: ${entry}`);
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (prefix !== undefined) {
      const bits = Number(prefix);
      if (!Number.isInteger(bits) || bits < 0 || bits > (family === 6 ? 128 : 32)) {
        throw new AuthConfigError(`Ungültiges Präfix in MEMORYINK_TRUSTED_PROXIES: ${entry}`);
      }
      list.addSubnet(addr, bits, type);
    } else {
      list.addAddress(addr, type);
    }
  }
  return (address) => {
    if (!address) return false;
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) as sent by dual-stack sockets
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    const addr = mapped ? mapped[1]! : address;
    const family = isIP(addr);
    if (!family) return false;
    return list.check(addr, family === 6 ? 'ipv6' : 'ipv4');
  };
}

export function parseAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const rawMode = (env.MEMORYINK_AUTH ?? 'none').trim().toLowerCase() || 'none';
  if (rawMode !== 'none' && rawMode !== 'token' && rawMode !== 'proxy') {
    throw new AuthConfigError(`MEMORYINK_AUTH muss none, token oder proxy sein (ist: ${rawMode})`);
  }
  const mode = rawMode as AuthMode;
  const trustedProxies = splitList(env.MEMORYINK_TRUSTED_PROXIES);
  if (mode === 'proxy' && trustedProxies.length === 0) {
    throw new AuthConfigError('MEMORYINK_AUTH=proxy verlangt MEMORYINK_TRUSTED_PROXIES (IPs/CIDRs des Reverse-Proxys)');
  }

  const secure = (env.COOKIE_SECURE ?? 'auto').trim().toLowerCase();
  if (!['auto', 'true', 'false'].includes(secure)) {
    throw new AuthConfigError(`COOKIE_SECURE muss auto, true oder false sein (ist: ${secure})`);
  }

  const corsOrigins = splitList(env.CORS_ORIGINS).map((o) => o.replace(/\/+$/, ''));
  return {
    mode,
    proxyHeader: (env.MEMORYINK_AUTH_HEADER || 'Remote-User').trim().toLowerCase(),
    trustedProxies,
    isTrustedProxy: compileAddressList(trustedProxies),
    corsOrigins,
    // Without CORS_ORIGINS: same origin only, plus localhost during development
    allowLocalhostOrigins: corsOrigins.length === 0 && env.NODE_ENV !== 'production',
    cookieSecure: secure === 'auto' ? 'auto' : secure === 'true',
    loginRateLimit: Math.max(1, Number(env.LOGIN_RATE_LIMIT) || 10),
    uploadRateLimit: Math.max(1, Number(env.UPLOAD_RATE_LIMIT) || 600),
    sessionMaxAgeDays: Math.min(3650, Math.max(1, Number(env.SESSION_MAX_AGE_DAYS) || 365)),
  };
}

const LOCALHOST_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** CORS origin check according to the config */
export function isAllowedOrigin(config: AuthConfig, origin: string): boolean {
  if (config.corsOrigins.includes(origin)) return true;
  return config.allowLocalhostOrigins && LOCALHOST_ORIGIN.test(origin);
}
