// The few JSON reads the node table's check and its text form need, restated here so the folder
// imports nothing: `bridge/json.ts` and `web/src/lib/json.ts` are separate trees, and the bridge, the
// phone and tests all load this folder. Keep the type identical to theirs.

/** Any value JSON can carry. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

/** A JSON object. Optional properties are allowed; `JSON.stringify` omits them. */
export type JsonObject = { [key: string]: JsonValue | undefined };

/**
 * A JSON value narrowed to a string, or `undefined` when it is anything else. The tag is read, not
 * `typeof`, as in `web/src/lib/json.ts`: this is the boundary where a document's representation is
 * asked, once.
 */
export function asString(value: JsonValue | undefined): string | undefined {
  // SAFETY: `Object.prototype.toString` reports the value's own primitive tag, which a parsed document
  // cannot spoof (`Symbol.toStringTag` is a symbol key and JSON has only string keys), so
  // `[object String]` means the value IS a string.
  return Object.prototype.toString.call(value) === "[object String]" ? (value as string) : undefined;
}

/** A JSON value narrowed to an object, or `undefined` for a scalar, an array, `null` or nothing. */
export function asObject(value: JsonValue | undefined): JsonObject | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return undefined;
  if (!(value instanceof Object)) return undefined;
  return value;
}

/** A JSON value narrowed to a list, or `undefined` when it is anything else. */
export function asList(value: JsonValue | undefined): JsonValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}
