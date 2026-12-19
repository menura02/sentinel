/**
 * Stand-in for the Workers `cloudflare:sockets` module in tests. Tests pass
 * their own connect function to the port check; this one always fails.
 */
export function connect() {
  throw new Error('cloudflare:sockets is not available in tests');
}
