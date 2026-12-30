/** Match the JSON wire boundary: remove undefined object members, normalize
 * non-finite numbers and reject values JSON cannot serialize. This is not a
 * structured clone; snapshots and events must retain their JSON semantics. */
export function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
