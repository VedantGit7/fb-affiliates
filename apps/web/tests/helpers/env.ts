/**
 * Receivers a test starts (postbacks, webhooks): where they listen, and the host the app calls
 * them on. With the app in containers (scripts/test-images.sh), TEST_RECEIVER_HOST is an address
 * of this machine that the containers and the tests can both reach; receivers then listen on
 * every address.
 */
export const RECEIVER_HOST = process.env.TEST_RECEIVER_HOST || '127.0.0.1';
export const RECEIVER_LISTEN = process.env.TEST_RECEIVER_HOST ? '0.0.0.0' : '127.0.0.1';

export const BASE_URL = process.env.TEST_BASE_URL ?? 'http://localhost:3100';
export const TRACKER_URL = process.env.TEST_TRACKER_URL ?? 'http://localhost:3200';
export const API_URL = process.env.TEST_API_URL ?? 'http://localhost:3300';
export const SIM_URL = process.env.TEST_SIM_URL ?? 'http://127.0.0.1:4010';
export const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';

/**
 * A random fake client IP (TEST-NET-2 range) per test client, so per-IP rate limits
 * do not collide between tests or between test runs.
 */
export function testIp(): string {
  const r = (max: number) => 1 + Math.floor(Math.random() * max);
  return `198.51.${r(254)}.${r(254)}`;
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@fb.test`;
}
