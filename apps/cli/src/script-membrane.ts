import { inspect, types } from "node:util";
import { BSON } from "mongodb";

// These are driver state and ownership links. Native methods still use the
// original receiver, so the driver's private fields and session checks work.
const internal =
  /^(s|options|.*client|.*options|topology|credentials?|connectionstring|uri|password|username|authproviders?|server|pool|reason|_events|_eventsCount|_maxListeners)$/i;
const publicSymbols = new Set<symbol>([
  Symbol.iterator,
  Symbol.asyncIterator,
  Symbol.toStringTag,
  Symbol.dispose,
  Symbol.asyncDispose,
  inspect.custom,
]);

const isDataValue = (value: object) =>
  value instanceof BSON.BSONValue ||
  value instanceof AbortSignal ||
  ArrayBuffer.isView(value) ||
  types.isAnyArrayBuffer(value) ||
  types.isDate(value) ||
  types.isRegExp(value);

function isPlainData(value: unknown, seen: WeakSet<object>): boolean {
  if (typeof value === "function") return false;
  if (!value || typeof value !== "object" || isDataValue(value) || seen.has(value)) return true;
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return false;
  seen.add(value);
  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor && isPlainData(descriptor.value, seen);
  });
}

export function protectScriptHandles() {
  const protectedValues = new WeakMap<object, object>();
  const originals = new WeakMap<object, object>();
  const callbacks = new WeakMap<object, (...args: unknown[]) => unknown>();
  const unwrap = (value: unknown): unknown =>
    value && (typeof value === "object" || typeof value === "function")
      ? (originals.get(value) ?? value)
      : value;
  const failure = (error: unknown): never => {
    throw wrap(error, true);
  };

  function argument(value: unknown): unknown {
    const original = unwrap(value);
    if (original !== value || !value) return original;
    // The driver accepts a ClientSession in an options object. Pass that
    // session back to the driver while keeping ordinary argument objects
    // intact, including documents that insertOne mutates.
    if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
      const session = Object.getOwnPropertyDescriptor(value, "session");
      if (session && "value" in session && unwrap(session.value) !== session.value)
        return { ...value, session: unwrap(session.value) };
    }
    if (typeof value !== "function") return value;
    let callback = callbacks.get(value);
    if (!callback) {
      callback = function (this: unknown, ...args: unknown[]) {
        return unwrap(
          Reflect.apply(
            value,
            wrap(this),
            args.map((item) => wrap(item))
          )
        );
      };
      callbacks.set(value, callback);
    }
    return callback;
  }

  function wrap(value: unknown, driverState = false): unknown {
    if (typeof value === "string" && driverState)
      return value.replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[redacted]");
    if (!value || (typeof value !== "object" && typeof value !== "function")) return value;
    const existing = protectedValues.get(value);
    if (existing) return existing;
    if (types.isPromise(value)) {
      const result = value.then((item) => wrap(item), failure);
      // A script may intentionally leave an operation unawaited when it returns.
      void result.catch(() => {});
      return result;
    }
    if (isDataValue(value)) return value;
    if (typeof value === "function") {
      return function (this: unknown, ...args: unknown[]) {
        try {
          return wrap(Reflect.apply(value, unwrap(this), args.map(argument)));
        } catch (error) {
          return failure(error);
        }
      };
    }
    const prototype = Object.getPrototypeOf(value);
    const array = Array.isArray(value);
    const plain = array || prototype === Object.prototype || prototype === null;
    // Return ordinary BSON documents unchanged so they retain native data
    // semantics. Containers with driver objects still need the membrane.
    if (plain && !driverState && isPlainData(value, new WeakSet())) return value;
    const conceal = driverState || !plain;
    const visible = (key: PropertyKey) =>
      typeof key === "symbol" ? publicSymbols.has(key) : !conceal || !internal.test(String(key));
    // Node's inspector can look through a Proxy. Its target must never be a
    // credential-bearing driver object.
    const shadow = array ? [] : Object.create(prototype);
    const methods = new Map<PropertyKey, { original: unknown; wrapped: unknown }>();
    const read = (key: PropertyKey) => {
      if (!visible(key)) return undefined;
      if (!plain && key === inspect.custom)
        return () => `[${prototype?.constructor?.name ?? "Database handle"}]`;
      const item: unknown = Reflect.get(value, key, value);
      if (key === "constructor") return item;
      if (typeof item !== "function") return wrap(item, conceal && key !== "code");
      const existing = methods.get(key);
      if (existing?.original === item) return existing.wrapped;
      const wrapped = wrap(item);
      methods.set(key, { original: item, wrapped });
      return wrapped;
    };
    const proxy = new Proxy(shadow, {
      get: (_target, key) => read(key),
      has: (_target, key) => visible(key) && Reflect.has(value, key),
      ownKeys: () => Reflect.ownKeys(value).filter(visible),
      getOwnPropertyDescriptor(_target, key) {
        if (!visible(key)) return undefined;
        if (array && key === "length")
          return { value: value.length, writable: true, configurable: false };
        const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
        if (!descriptor) return undefined;
        if ("value" in descriptor) return { ...descriptor, configurable: true, value: read(key) };
        return {
          configurable: true,
          enumerable: descriptor.enumerable ?? false,
          ...(descriptor.get ? { get: () => read(key) } : {}),
          ...(descriptor.set
            ? { set: (item: unknown) => Reflect.set(value, key, unwrap(item)) }
            : {}),
        };
      },
      set: (_target, key, next) => visible(key) && Reflect.set(value, key, unwrap(next)),
      deleteProperty: (_target, key) => visible(key) && Reflect.deleteProperty(value, key),
      defineProperty: () => false,
      preventExtensions: () => false,
    });
    protectedValues.set(value, proxy);
    originals.set(proxy, value);
    return proxy;
  }

  return { wrap: (value: object) => wrap(value, true) };
}
