/** On-chain `created_at` / `expires_at` are unix seconds. SessionRecord uses milliseconds. */
export function chainUnixSecondsToMs(seconds: number): number {
  return seconds * 1000;
}

/** `expiresAtMs` must already be milliseconds, matching `Date.now()`. */
export function isSessionExpired(expiresAtMs: number, now = Date.now()): boolean {
  return now > expiresAtMs;
}
