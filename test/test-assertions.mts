import assert from 'node:assert/strict';

// Narrow a fixture lookup and fail if the expected value is absent.
export function requireValue<T>(value: T | null | undefined, message?: string): T {
  assert.ok(value !== null && value !== undefined, message);
  return value;
}
