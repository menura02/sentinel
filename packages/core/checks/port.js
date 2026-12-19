/**
 * TCP port check: opens a connection (optionally with TLS) and closes it as
 * soon as it is established. Uses the Workers TCP socket API.
 */
import { connect } from 'cloudflare:sockets';

/** How long a connection may take before it counts as a failure. */
export const TIMEOUT_MS = 10_000;

/**
 * @typedef {object} PortMetrics
 * @property {number} response_ms   time until the connection (and TLS handshake) was established, or until the failure
 * @property {string | null} error  'timeout', 'blocked' or 'connect_failed' when the check failed, otherwise null
 */

/**
 * @param {{ host: string, port: number, tls?: boolean | number }} monitor
 * @param {object} [_env]
 * @param {{ now?: () => number, timeoutMs?: number, connect?: typeof connect }} [options]
 * @returns {Promise<{ ok: boolean, metrics: PortMetrics, findings: never[] }>}
 */
export async function check(monitor, _env, options = {}) {
  const now = options.now ?? (() => Date.now());
  const open = options.connect ?? connect;
  const started = now();
  /** @type {ReturnType<typeof connect> | null} */
  let socket = null;
  let timer;
  let error = null;
  try {
    socket = open({ hostname: monitor.host, port: monitor.port }, { secureTransport: monitor.tls ? 'on' : 'off', allowHalfOpen: false });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), options.timeoutMs ?? TIMEOUT_MS);
    });
    await Promise.race([socket.opened, timeout]);
  } catch (err) {
    error = errorCode(err);
  } finally {
    clearTimeout(timer);
  }
  const responseMs = Math.max(0, Math.round(now() - started));
  try {
    await socket?.close();
  } catch {
    // already closed
  }
  return { ok: error === null, metrics: { response_ms: responseMs, error }, findings: [] };
}

/** @param {unknown} err */
function errorCode(err) {
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'timeout') return 'timeout';
  // Cloudflare refuses its own IP ranges, private networks and port 25.
  if (/proxy request failed|prohibited|not allowed/i.test(message)) return 'blocked';
  return 'connect_failed';
}
