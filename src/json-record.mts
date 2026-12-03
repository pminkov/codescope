// Check the object shape used by JSON payloads before accessing their keys.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

// Narrow dynamic keys without accepting inherited properties.
export function hasOwnKey<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(value, key);
}

// Check an error from a filesystem operation without assuming every rejection is an Error.
export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
