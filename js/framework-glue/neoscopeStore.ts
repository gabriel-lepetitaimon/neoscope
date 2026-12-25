import * as React from "react";
import { create, StoreApi, UseBoundStore } from "zustand";
import { CachedFieldDef, CacheKey, NeoscopeTransport } from "./resourceCache";
import { useStoreWithEqualityFn } from "zustand/traditional";

export type { CachedFieldDef, CacheKey, NeoscopeTransport };

// ============================================================================
//   --- NEOSCOPE STORE FACTORY ---
// ============================================================================
export type CommandHook<Fn extends (...args: any[]) => any> = (handler: Fn) => void;

/**
 * Creates a `[createStoreInstance, boundStore]` pair from a declarative `ModelSchema`.
 *
 * - `createStoreInstance(emitEvent)` instantiates an isolated Zustand store per widget mount
 *   (provided via `NeoscopeStoreContext`).
 * - `boundStore` exposes `.use(selector, equalityFn)` to read state and trigger scoped actions/events
 *   inside React components, and `.sub(key)` to navigate nested submodels or record entries.
 *
 * @example
 * ```tsx
 * const [createCounterStore, useCounterStore] = createNeoscopeStore({
 *   count: field(0),
 *   onReset: event<() => void>(),
 * });
 *
 * function Counter() {
 *   const { count, set, onReset } = useCounterStore.use();
 *   return (
 *     <button onClick={() => set({ count: count + 1 })} onDoubleClick={() => onReset()}>
 *       {count}
 *     </button>
 *   );
 * }
 * ```
 *
 * @param rawSchema - Declarative schema defining fields, private fields, cached resources, submodels, events, commands, and actions.
 * @returns A 2-tuple `[createStoreInstance, boundStore]` for creating store instances and accessing state in React.
 */
export function createNeoscopeStore<S extends ModelSchema>(
  rawSchema: S & ThisType<ActionContext<InferData<S>> & InferModel<S>>,
): [NeoscopeStoreFactory<InferModel<S>>, NeoscopeBoundStore<InferModel<S>>] {
  const schema = model(rawSchema);
  type Model = InferModel<S>;

  // 1. Factory function that creates a new isolated store instance
  const createStoreInstance = (emitEvent?: EventEmitter): NeoscopeStore<Model> => {
    const initialState = buildInitialState(schema);
    const commandHandlers = new Map<string, (...args: any[]) => any>();
    const commandHooks = new Map<string, CommandHook<any>>();
    const pendingCommands: Array<{ name: string; args: any[]; kwargs?: Record<string, any> }> = [];

    const store = create<Model>(() => ({ ...initialState })) as NeoscopeStore<Model>;

    store.schema = schema;
    store.initialState = () => buildInitialState(schema);
    store.emitEvent = emitEvent;

    // --- Command registration & dispatch ---
    store.registerCommand = (name, handler) => {
      commandHandlers.set(name, handler);

      for (let i = 0; i < pendingCommands.length; ) {
        if (pendingCommands[i].name === name) {
          const [cmd] = pendingCommands.splice(i, 1);
          if (cmd.kwargs && Object.keys(cmd.kwargs).length > 0) handler(...cmd.args, cmd.kwargs);
          else handler(...cmd.args);
        } else i++;
      }

      return () => {
        if (commandHandlers.get(name) === handler) {
          commandHandlers.delete(name);
        }
      };
    };

    store.dispatchCommand = (name, args = [], kwargs) => {
      const handler = commandHandlers.get(name);
      if (!handler) {
        pendingCommands.push({ name, args, kwargs });
        return undefined;
      }
      if (kwargs && Object.keys(kwargs).length > 0) return handler(...args, kwargs);

      return handler(...args);
    };

    store._getOrCreateCommandHook = (path: string): CommandHook<any> => {
      let hookFn = commandHooks.get(path);
      if (!hookFn) {
        hookFn = (handler: (...args: any[]) => any) => {
          const handlerRef = React.useRef(handler);
          handlerRef.current = handler;

          React.useEffect(() => {
            return store.registerCommand(path, (...args: any[]) => handlerRef.current(...args));
          }, []);
        };
        commandHooks.set(path, hookFn);
      }
      return hookFn;
    };

    // --- Watchers & Sync Hold ---
    let syncHoldCount = 0;
    const watchers = new Set<WatcherEntry>();

    const deliverWatcher = (entry: WatcherEntry, force = false) => {
      if (entry.timeout) {
        clearTimeout(entry.timeout);
        entry.timeout = null;
      }
      if (!force && entry.holdable && syncHoldCount > 0) return;
      if (!entry.hasPending) return;

      entry.hasPending = false;
      entry.listener(store.getState());
    };

    const scheduleWatcher = (entry: WatcherEntry) => {
      if (entry.timeout || entry.throttleMs <= 0) return;
      entry.timeout = setTimeout(() => {
        entry.timeout = null;
        if (entry.hasPending && !(entry.holdable && syncHoldCount > 0)) {
          deliverWatcher(entry);
          scheduleWatcher(entry);
        }
      }, entry.throttleMs);
    };

    store.subscribe(() => {
      for (const entry of watchers) {
        entry.hasPending = true;
        if (entry.holdable && syncHoldCount > 0) continue;
        if (!entry.timeout) {
          deliverWatcher(entry);
          scheduleWatcher(entry);
        }
      }
    });

    store.isSyncHeld = () => syncHoldCount > 0;

    store.releaseSync = () => {
      if (syncHoldCount === 0) return;
      syncHoldCount -= 1;
      if (syncHoldCount === 0) {
        for (const entry of watchers) {
          if (entry.holdable && entry.hasPending) {
            deliverWatcher(entry);
            scheduleWatcher(entry);
          }
        }
      }
    };

    store.holdSync = () => {
      syncHoldCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        store.releaseSync();
      };
    };

    store.watch = (listener, opts) => {
      const entry: WatcherEntry = {
        listener,
        throttleMs: opts?.throttleMs ?? 0,
        holdable: opts?.holdable ?? false,
        hasPending: false,
        timeout: null,
      };
      watchers.add(entry);

      const unsub = (() => {
        deliverWatcher(entry, true);
        watchers.delete(entry);
      }) as WatchSubscription;

      unsub.flush = () => deliverWatcher(entry, true);

      return unsub;
    };

    return store;
  };

  // Helper to resolve a child schema node from a parent node + key
  const resolveChildSchemaNode = (parentNode: SchemaNode, targetObj: any, prop: string): SchemaNode | undefined => {
    if (parentNode.__kind === "submodel") {
      return parentNode.schema[prop];
    }
    if (parentNode.__kind === "submodel_discriminated") {
      const tag = targetObj?.[parentNode.discriminatorKey] ?? parentNode.defaultSchemaKey;
      return tag ? parentNode.schemas[tag]?.[prop] : undefined;
    }
    if (parentNode.__kind === "record") {
      return { __kind: "submodel", schema: parentNode.itemSchema };
    }
    if (parentNode.__kind === "record_discriminated") {
      const tag = targetObj?.[prop]?.[parentNode.discriminatorKey];
      return tag ? { __kind: "submodel", schema: parentNode.schemas[tag] } : undefined;
    }
    return undefined;
  };

  // 2. Recursive factory building a scoped UseNeoscopeBoundStore for any path
  const createBoundStore = <SubState extends Record<string, any>>(
    pathSegments: string[],
  ): NeoscopeBoundStore<SubState> => {
    const subCache = new Map<string, NeoscopeBoundStore<any>>();

    const wrapSubState = (rootState: any, store: NeoscopeStore<any>): SubState => {
      let currentNode: SchemaNode | undefined = { __kind: "submodel", schema };
      let currentVal: any = rootState;
      let currentPrefix = "";

      for (const seg of pathSegments) {
        if (!currentNode || currentVal == null) break;
        currentNode = resolveChildSchemaNode(currentNode, currentVal, seg);
        currentVal = currentVal[seg];
        currentPrefix = currentPrefix ? `${currentPrefix}.${seg}` : seg;
      }

      if (!currentNode || !currentVal || typeof currentVal !== "object") {
        return currentVal;
      }
      return createScopedProxy(currentNode, currentVal, currentPrefix, store);
    };

    return {
      path: pathSegments,
      useGetter(): () => SubState {
        const ctx = React.useContext(NeoscopeStoreContext);
        if (!ctx) throw new Error("This hook must be used within a NeoscopeStoreContext provider.");
        const { store } = ctx;
        return React.useCallback(() => wrapSubState(store.getState(), store), [store]);
      },

      use<U>(selector?: (state: SubState) => U, equalityFn?: (a: U, b: U) => boolean) {
        const ctx = React.useContext(NeoscopeStoreContext);
        if (!ctx) throw new Error("This hook must be used within a NeoscopeStoreContext provider.");
        const { store } = ctx;

        if (!selector) return store((state) => wrapSubState(state, store));

        return equalityFn
          ? useStoreWithEqualityFn(store, (state) => selector(wrapSubState(state, store)), equalityFn)
          : store((state) => selector(wrapSubState(state, store)));
      },

      sub<K extends SubModelKeys<SubState>>(key: K): NeoscopeBoundStore<SubState[K]> {
        let cached = subCache.get(key);
        if (!cached) {
          cached = createBoundStore<SubState[K]>([...pathSegments, key]);
          subCache.set(key, cached);
        }
        return cached;
      },
    };
  };

  return [createStoreInstance, createBoundStore<Model>([])];
}

/**
 * Creates path-scoped `scopedSet` and `scopedGet` state accessors targeting a nested slice (`prefix`)
 * inside the root Zustand `store`.
 *
 * This function is used by `createScopedProxy` when binding schema actions (`this.set`, `this.get`)
 * and default model methods (`model.set(...)`, `model.get()`) so that mutations remain localized to
 * their submodel path while preserving structural sharing along ancestor segments.
 *
 * Key behaviors:
 * - **Shallow change detection**: Compares patched keys against existing values via `hasShallowDiff`
 *   (`Object.is`) and returns the unchanged `rootState` reference if no property actually changed,
 *   preventing redundant Zustand notifications and Python state diffs.
 * - **Immutable path cloning**: Shallow-clones only the ancestor objects along `prefix` when applying
 *   a partial object or functional updater `(prev) => patch`.
 *
 * @param store - The root Neoscope Zustand store instance.
 * @param prefix - Dot-separated path to the target submodel (`""` for the root model).
 * @returns An object `{ scopedSet, scopedGet }` bound to the state slice at `prefix`.
 */
function createScopedHelpers(store: NeoscopeStore<any>, prefix: string) {
  const segments = prefix ? prefix.split(".") : [];

  const getAtPath = (rootState: any) => {
    let curr = rootState;
    for (const seg of segments) curr = curr?.[seg];
    return curr;
  };

  const scopedGet = () => getAtPath(store.getState());

  const scopedSet = (partial: any) => {
    if (segments.length === 0) {
      store.setState((rootState: any) => {
        const patch = typeof partial === "function" ? partial(rootState) : partial;
        if (!patch || !hasShallowDiff(rootState, patch)) return rootState;
        return { ...rootState, ...patch };
      });
      return;
    }

    store.setState((rootState: any) => {
      const prevSub = getAtPath(rootState);
      const patch = typeof partial === "function" ? partial(prevSub) : partial;
      if (!patch || !hasShallowDiff(prevSub, patch)) return rootState;

      const nextRoot = { ...rootState };
      let curr = nextRoot;
      for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i];
        curr[seg] = { ...curr[seg] };
        curr = curr[seg];
      }
      const lastSeg = segments[segments.length - 1];
      curr[lastSeg] = { ...prevSub, ...patch };
      return nextRoot;
    });
  };

  return { scopedSet, scopedGet };
}

const proxyCacheByPrefix = new Map<string, WeakMap<object, any>>();

/**
/**
 * Wraps a raw state slice (`targetObj`) in a recursive Proxy that binds schema-defined behaviors
 * (actions, events, commands, and nested submodels) to its exact path (`prefix`) inside the Zustand `store`.
 *
 * This function is used by `NeoscopeBoundStore.use()` (and internally by `freshProxy` when actions access
 * `this.get()` or sibling properties) to expose plain state slices as interactive models with path-scoped
 * mutations, event emitters, and command hooks without polluting the underlying Zustand state tree.
 *
 * Key behaviors implemented by the proxy:
 * - **Proxy memoization**: Caches proxies per `(prefix, targetObj)` pair via a `WeakMap` so repeated
 *   reads on unchanged state references preserve referential equality for React and Zustand selectors.
 * - **Scoped action binding**: Binds schema methods (`typeof childNode === "function"`) to a dynamic
 *   `this` context providing `this.set(...)` and `this.get()` scoped to `prefix`, while always reading
 *   the latest store state if sibling fields or methods (`this.<prop>`) are accessed asynchronously.
 * - **Frontend-to-Python event emission**: Intercepts `event` nodes and returns a callable emitter
 *   that dispatches `(path, args)` through `store.emitEvent`.
 * - **Python-to-Frontend command registration**: Intercepts `command` nodes and returns the React
 *   hook (`store._getOrCreateCommandHook(path)`) used by components to register command handlers.
 * - **Lazy nested wrapping**: Recursively wraps accessed `submodel`, `submodel_discriminated`,
 *   `record`, and `record_discriminated` properties on demand, while returning leaf values untouched.
 *
 * @param node - The schema node describing the current state slice.
 * @param targetObj - The raw state object at `prefix` to wrap.
 * @param prefix - Dot-separated path from the root store to `targetObj` (empty string `""` for root).
 * @param store - The underlying Neoscope Zustand store instance.
 * @returns A proxied model exposing state fields alongside bound actions, events, and command hooks.
 */
function createScopedProxy(node: SchemaNode, targetObj: any, prefix: string, store: NeoscopeStore<any>): any {
  if (!targetObj || typeof targetObj !== "object") return targetObj;

  let objCache = proxyCacheByPrefix.get(prefix);
  if (!objCache) {
    objCache = new WeakMap<object, any>();
    proxyCacheByPrefix.set(prefix, objCache);
  }

  const cachedProxy = objCache.get(targetObj);
  if (cachedProxy) return cachedProxy;

  const proxy = new Proxy(targetObj, {
    get(target, prop, receiver) {
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
      const path = prefix ? `${prefix}.${prop}` : prop;

      let childNode: SchemaNode | undefined;
      if (node.__kind === "submodel") {
        childNode = node.schema[prop];
      } else if (node.__kind === "submodel_discriminated") {
        const tag = target[node.discriminatorKey] ?? node.defaultSchemaKey;
        childNode = tag ? node.schemas[tag]?.[prop] : undefined;
      } else if (node.__kind === "record") {
        childNode = { __kind: "submodel", schema: node.itemSchema };
      } else if (node.__kind === "record_discriminated") {
        const tag = target[prop]?.[node.discriminatorKey];
        childNode = tag ? { __kind: "submodel", schema: node.schemas[tag] } : undefined;
      }

      if (typeof childNode === "function") {
        const { scopedSet, scopedGet } = createScopedHelpers(store, prefix);
        // Always read fresh state through a dynamic proxy if `this.<sibling>` is accessed inside an action
        const freshProxy = new Proxy(
          {},
          {
            get(_, innerProp) {
              if (innerProp === "set") return scopedSet;
              if (innerProp === "get") return () => createScopedProxy(node, scopedGet(), prefix, store);
              const freshTarget = scopedGet();
              return Reflect.get(createScopedProxy(node, freshTarget, prefix, store), innerProp);
            },
          },
        );
        return childNode.bind(freshProxy);
      }

      if (childNode?.__kind === "event") {
        return (...args: any[]) => {
          if (store.emitEvent) store.emitEvent(path, args);
          else console.warn(`[Neoscope] The event "${path}" was called but no emitter is attached.`);
        };
      }

      if (childNode?.__kind === "command") {
        return store._getOrCreateCommandHook(path);
      }

      const rawVal = Reflect.get(target, prop, receiver);
      if (
        childNode &&
        typeof childNode === "object" &&
        (childNode.__kind === "submodel" ||
          childNode.__kind === "submodel_discriminated" ||
          childNode.__kind === "record" ||
          childNode.__kind === "record_discriminated")
      )
        return createScopedProxy(childNode, rawVal, path, store);

      return rawVal;
    },
  });

  objCache.set(targetObj, proxy);
  return proxy;
}

// === STORE TYPE ===
export type NeoscopeStore<Model extends Record<string, any>> = UseBoundStore<StoreApi<Model>> & StoreExtensions<Model>;

// --- Actions & Events ---
export type ScopedSet<Data> = (
  partial: Data | Partial<Data> | ((state: Data) => Data | Partial<Data>),
  replace?: false,
) => void;

export type ScopedGet<Data> = () => Data;

export type ActionContext<Data> = {
  set: ScopedSet<Data>;
  get: ScopedGet<Data>;
};

export type ActionMethod<Fn extends (...args: any[]) => any = (...args: any[]) => any> = Fn;

export type EventMap<T = any> = {
  [K in keyof T]: (...args: any[]) => void;
};
export type EventEmitter = (eventName: string, args: any[]) => void;

// --- Store extensions ---
interface StoreExtensions<Model extends Record<string, any>> {
  schema: ModelSchema;
  initialState: () => Model;
  emitEvent?: EventEmitter;
  registerCommand: (name: string, handler: (...args: any[]) => any) => () => void;
  dispatchCommand: (name: string, args?: any[], kwargs?: Record<string, any>) => any;
  _getOrCreateCommandHook: (path: string) => CommandHook<any>;
  holdSync: () => () => void; // Retourne aussi une fonction `unfreeze` pratique !
  releaseSync: () => void;
  isSyncHeld: () => boolean;
  watch: (listener: (state: Model) => void, options?: WatchOptions) => WatchSubscription;
}

// --- Store Watchers ---
export interface WatchOptions {
  throttleMs?: number;
  holdable?: boolean;
}

export interface WatchSubscription {
  (): void;
  flush: () => void;
}

interface WatcherEntry<Model = any> {
  listener: (state: Model) => void;
  throttleMs: number;
  holdable: boolean;
  hasPending: boolean;
  timeout: ReturnType<typeof setTimeout> | null;
}

// === NeoscopeStoreFactory ===
export type NeoscopeStoreFactory<Model extends Record<string, any>> = (
  emitEvent?: EventEmitter,
) => NeoscopeStore<Model>;

export interface NeoscopeContextValue {
  store: NeoscopeStore<any>;
  transport: NeoscopeTransport;
}

export const NeoscopeStoreContext = React.createContext<NeoscopeContextValue | null>(null);

type SubModelKeys<State> = {
  [K in keyof State & string]: State[K] extends (...args: any[]) => any
    ? never
    : State[K] extends CacheKey<any>
      ? never
      : State[K] extends Record<string, any>
        ? K
        : never;
}[keyof State & string];

export interface NeoscopeBoundStore<State> {
  readonly path: string[];
  useGetter(): () => State;
  use(): State;
  use<U>(selector: (state: State) => U, equalityFn?: (a: U, b: U) => boolean): U;
  sub<K extends SubModelKeys<State>>(key: K): NeoscopeBoundStore<State[K]>;
}

// ============================================================================
//    --- SCHEMA DEFINITION FOR NEOSCOPE STORES ---
// ============================================================================

const textDecoder = new TextDecoder();
export type Serializer<T> = (val: T) => any;
export type Deserializer<T> = (raw: any) => T;

/** Wrap a string parser (e.g. `parseImageString`, `LabelMap.parse`) so it transparently accepts `string | Uint8Array`. */
export function textDeserializer<T>(parse: (text: string) => T): Deserializer<T> {
  return (raw: unknown): T => {
    if (raw instanceof Uint8Array) {
      return parse(textDecoder.decode(raw));
    }
    if (typeof raw === "string") {
      return parse(raw);
    }
    throw new Error(`Expected string or Uint8Array, got ${typeof raw}`);
  };
}

/** Wrap a JSON parser so it works both for standard JSON fields and binary `cachedField` streams. */
export function jsonDeserializer<T>(parse: (data: any) => T): Deserializer<T> {
  return (raw: unknown): T => {
    if (raw instanceof Uint8Array) {
      return parse(JSON.parse(textDecoder.decode(raw)));
    }
    return parse(raw);
  };
}

export interface FieldDef<T = any> {
  readonly __kind: "field";
  default: T | (() => T);
  serialize?: Serializer<T>;
  deserialize?: Deserializer<T>;
}

export interface SubModelDef<S extends ModelSchema = ModelSchema> {
  readonly __kind: "submodel";
  schema: S;
}

export interface SubModelDiscriminatedDef<
  D extends string = string,
  M extends Record<string, ModelSchema> = Record<string, ModelSchema>,
> {
  readonly __kind: "submodel_discriminated";
  discriminatorKey: D;
  schemas: M;
  defaultSchemaKey?: keyof M;
}

export interface RecordDef<S extends ModelSchema = ModelSchema> {
  readonly __kind: "record";
  itemSchema: S;
  default: Record<string, InferModel<S>>;
}

export interface RecordDiscriminatedDef<
  D extends string = string,
  M extends Record<string, ModelSchema> = Record<string, ModelSchema>,
> {
  readonly __kind: "record_discriminated";
  discriminatorKey: D;
  schemas: M;
  default: Record<string, InferUnionModel<M>>;
}

export interface EventDef<Fn extends (...args: any[]) => void = (...args: any[]) => void> {
  readonly __kind: "event";
  readonly _signature?: Fn;
}

export interface CommandDef<Fn extends (...args: any[]) => any = (...args: any[]) => any> {
  readonly __kind: "command";
  readonly _signature?: Fn;
}

export interface PrivateFieldDef<T = any> {
  readonly __kind: "private_field";
  default: T | (() => T);
}

export type SchemaNode =
  | FieldDef<any>
  | CachedFieldDef<any>
  | EventDef<any>
  | CommandDef<any>
  | ActionMethod<any>
  | SubModelDef<any>
  | SubModelDiscriminatedDef<any, any>
  | RecordDef<any>
  | RecordDiscriminatedDef<any, any>
  | PrivateFieldDef<any>;

export type ModelSchema = { [key: string]: SchemaNode };

export type DefaultModelActions<Data> = {
  set: ScopedSet<Data>;
  get: ScopedGet<Data>;
};

/**
 * Normalizes a `ModelSchema` by injecting default `set` and `get` action methods alongside user-defined
 * fields and actions, while providing TypeScript `ThisType` inference for `this.set` and `this.get`.
 *
 * This function is used by `createNeoscopeStore`, `subModel`, `subModelDiscriminated`, `recordOf`,
 * and `recordOfDiscriminated` (as well as directly when defining reusable standalone schemas) so that
 * every model and nested submodel exposes uniform `.set(...)` and `.get()` methods at runtime.
 *
 * @param schema - The raw schema definition object.
 * @returns The enriched schema containing default `set` and `get` action handlers.
 */
export function model<S extends ModelSchema>(schema: S & ThisType<ActionContext<InferData<S>> & InferModel<S>>): S {
  return {
    set(partial: Parameters<ScopedSet<InferData<S>>>[0]) {
      this.set(partial);
    },
    get() {
      return this.get();
    },
    ...schema,
  } as S;
}

/**
 * Declares a bidirectional state field automatically synchronized between Python and the Frontend.
 *
 * @example
 * ```ts
 * opacity: field(1.0),
 * domain: field<Rect | null>(null, {
 *   serialize: (r) => r?.toArray() ?? null,
 *   deserialize: (raw) => (raw ? asRect(raw) : null),
 * }),
 * ```
 *
 * @param defaultValue - Initial value or factory function `() => T` used when instantiating the store.
 * @param opts - Optional custom `serialize` (Frontend -> Python) and `deserialize` (Python -> Frontend) converters.
 * @returns A `FieldDef<T>` schema node.
 */
export function field<T>(
  defaultValue: T | (() => T),
  opts?: { serialize?: Serializer<T>; deserialize?: Deserializer<T> },
): FieldDef<T> {
  return { __kind: "field", default: defaultValue, ...opts };
}

/**
 * Declares a client-only state field stored in the Zustand store without synchronizing with Python.
 * Useful for UI-derived or asynchronously computed state (such as resolved bounding boxes) that
 * needs reactive updates across components without sending diffs back to Python.
 *
 * @example
 * ```ts
 * _bbox: privateField<Rect>(() => Rect.EMPTY),
 * // Later in a component:
 * model.set({ _bbox: computedRect });
 * ```
 *
 * @param defaultValue - Initial value or factory function `() => T` used when instantiating the store.
 * @returns A `PrivateFieldDef<T>` schema node.
 */
export function privateField<T>(defaultValue: T | (() => T)): PrivateFieldDef<T> {
  return { __kind: "private_field", default: defaultValue };
}

/**
 * Declares a read-only heavy resource field backed by Neoscope's asynchronous `ResourceCache`.
 * Large payloads (images, label maps, binary buffers) are transferred via `"rsc::..."` keys
 * and resolved in React components using `useCache(model.myField)`.
 *
 * @example
 * ```ts
 * image: cachedField<ColorImage>(EMPTY_COLOR_IMAGE, {
 *   deserialize: textDeserializer(parseImageString),
 * }),
 * ```
 *
 * @param defaultValue - Placeholder value returned by `useCache` before the resource finishes loading.
 * @param opts - Optional `deserialize` parser applied to the fetched payload.
 * @returns A `CachedFieldDef<T>` schema node.
 */
export function cachedField<T>(
  defaultValue: T | (() => T),
  opts?: { deserialize?: Deserializer<T> },
): CachedFieldDef<T> {
  return { __kind: "cached_field", default: defaultValue, ...opts };
}

/**
 * Declares a Frontend-to-Python event callback on the model.
 * Calling `model.myEvent(...args)` inside a component forwards the event and its arguments to Python.
 *
 * @example
 * ```ts
 * click: event<(y: number, x: number) => void>(),
 * // Inside a component:
 * model.click(12, 34);
 * ```
 *
 * @returns An `EventDef<Fn>` schema node.
 */
export function event<Fn extends (...args: any[]) => void>(): EventDef<Fn> {
  return { __kind: "event" };
}

/**
 * Declares a Python-to-Frontend imperative command hook on the model.
 * Inside a React component, call `model.myCommand((...args) => { ... })` to register the handler
 * invoked when Python triggers the command.
 *
 * @example
 * ```ts
 * resetView: command<() => void>(),
 * // Inside a component:
 * model.resetView(() => zoomController.setZoom(0));
 * ```
 *
 * @returns A `CommandDef<Fn>` schema node.
 */
export function command<Fn extends (...args: any[]) => any>(): CommandDef<Fn> {
  return { __kind: "command" };
}

/**
 * Nests a child `ModelSchema` under a property of the parent model, preserving scoped actions
 * (`this.set`, `this.get`) and granular `store.sub("child")` subscriptions.
 *
 * @example
 * ```ts
 * style: subModel({
 *   color: field("#ffffff"),
 *   width: field(2),
 * }),
 * ```
 *
 * @param schema - The child `ModelSchema` definition.
 * @returns A `SubModelDef<S>` schema node.
 */
export function subModel<S extends ModelSchema>(
  schema: S & ThisType<ActionContext<InferData<S>> & InferModel<S>>,
): SubModelDef<S> {
  return { __kind: "submodel", schema: model(schema) };
}

/**
 * Nests a polymorphic child submodel whose active schema is chosen dynamically from `schemas`
 * using the value of `discriminatorKey`.
 *
 * @example
 * ```ts
 * tool: subModelDiscriminated("type", {
 *   pan: { type: field("pan"), speed: field(1) },
 *   brush: { type: field("brush"), radius: field(5) },
 * }, "pan"),
 * ```
 *
 * @param discriminatorKey - Property name identifying the active variant tag.
 * @param schemas - Dictionary mapping variant tags to their `ModelSchema` definitions.
 * @param defaultSchemaKey - Optional default variant tag used when initializing state.
 * @returns A `SubModelDiscriminatedDef<D, M>` schema node.
 */
export function subModelDiscriminated<D extends string, M extends Record<string, ModelSchema>>(
  discriminatorKey: D,
  schemas: { [K in keyof M]: M[K] & ThisType<ActionContext<InferData<M[K]>> & InferModel<M[K]>> },
  defaultSchemaKey?: keyof M,
): SubModelDiscriminatedDef<D, M> {
  const initialKey = defaultSchemaKey ?? (Object.keys(schemas)[0] as keyof M | undefined);
  const wrappedSchemas = Object.fromEntries(Object.entries(schemas).map(([k, s]) => [k, model(s)])) as M;
  return {
    __kind: "submodel_discriminated",
    discriminatorKey,
    schemas: wrappedSchemas,
    defaultSchemaKey: initialKey,
  };
}

/**
 * Declares a dynamic dictionary (`Record<string, Model>`) of homogeneous submodels synchronized
 * with a Python `dict`. Supports per-entry `store.sub("key")` access and automatic deletion diffs.
 *
 * @example
 * ```ts
 * markers: recordOf({
 *   label: field(""),
 *   pos: field<[number, number]>([0, 0]),
 * }),
 * ```
 *
 * @param itemSchema - The `ModelSchema` shared by every entry in the dictionary.
 * @param defaultValue - Optional initial dictionary of entries.
 * @returns A `RecordDef<S>` schema node.
 */
export function recordOf<S extends ModelSchema>(
  itemSchema: S & ThisType<ActionContext<InferData<S>> & InferModel<S>>,
  defaultValue: Record<string, InferModel<S>> = {},
): RecordDef<S> {
  return { __kind: "record", itemSchema: model(itemSchema), default: defaultValue };
}

/**
 * Declares a dynamic dictionary (`Record<string, UnionModel>`) of polymorphic submodels where each
 * entry's schema is selected by `discriminatorKey` (e.g. `View2D.layers` or `Mosaic.widgets`).
 *
 * @example
 * ```ts
 * layers: recordOfDiscriminated("layer_type", {
 *   ColorMap: ColorMapSchema,
 *   Graph: GraphSchema,
 * }),
 * ```
 *
 * @param discriminatorKey - Property name identifying each entry's variant tag.
 * @param schemas - Dictionary mapping variant tags to their `ModelSchema` definitions.
 * @param defaultValue - Optional initial dictionary of entries.
 * @returns A `RecordDiscriminatedDef<D, M>` schema node.
 */
export function recordOfDiscriminated<D extends string, M extends Record<string, ModelSchema>>(
  discriminatorKey: D,
  schemas: { [K in keyof M]: M[K] & ThisType<ActionContext<InferData<M[K]>> & InferModel<M[K]>> },
  defaultValue: Record<string, InferUnionModel<M>> = {},
): RecordDiscriminatedDef<D, M> {
  const wrappedSchemas = Object.fromEntries(Object.entries(schemas).map(([k, s]) => [k, model(s)])) as M;
  return {
    __kind: "record_discriminated",
    discriminatorKey,
    schemas: wrappedSchemas,
    default: defaultValue,
  };
}

/** Union of inferred models for a dictionary of schemas */
export type InferUnionModel<M extends Record<string, ModelSchema>> = {
  [K in keyof M]: InferModel<M[K]>;
}[keyof M];

/** Extract only state fields (excluding action methods) for `this.set` and `this.get` */
export type InferData<S extends ModelSchema> = {
  [K in keyof S as S[K] extends (...args: any[]) => any ? never : K]: S[K] extends FieldDef<infer T>
    ? T
    : S[K] extends CachedFieldDef<any>
      ? CacheKey<S[K]>
      : S[K] extends EventDef<infer Fn>
        ? Fn
        : S[K] extends CommandDef<infer Fn>
          ? CommandHook<Fn>
          : S[K] extends SubModelDef<infer Sub>
            ? InferModel<Sub>
            : S[K] extends SubModelDiscriminatedDef<any, infer M>
              ? InferUnionModel<M>
              : S[K] extends RecordDef<infer Item>
                ? Record<string, InferModel<Item>>
                : S[K] extends RecordDiscriminatedDef<any, infer M>
                  ? Record<string, InferUnionModel<M>>
                  : S[K] extends PrivateFieldDef<infer T>
                    ? T
                    : never;
};

/** Automatic type inference for the state and actions of a model based on its schema */
export type InferModel<S extends ModelSchema> = {
  [K in keyof S]: S[K] extends (...args: any[]) => any ? S[K] : K extends keyof InferData<S> ? InferData<S>[K] : never;
} & DefaultModelActions<InferData<S>>;

/** Automatic type inference for NeoscopeStore of a Model schema */
export type StoreBySchema<S extends ModelSchema> = NeoscopeBoundStore<InferModel<S>>;

/**
 * Traverses a `ModelSchema` along a dot-split `path` to locate the target leaf or submodel `SchemaNode`.
 *
 * This function is used by `applyUpdates` when applying incoming Python patches so each flat path
 * (`"layers.bg.opacity"`) is resolved against the active discriminated variant (`discriminatorKey`)
 * before deserializing its value.
 *
 * @param schema - Root `ModelSchema` of the store.
 * @param path - Array of path segments leading to the target node.
 * @param currentState - Current root store state used to resolve active discriminated tags.
 * @param incomingValue - Optional incoming patch value whose discriminator tag overrides `currentState`.
 * @returns The resolved `SchemaNode`, or `null` if the path does not match any valid node.
 */
export function resolveSchemaNode(
  schema: ModelSchema,
  path: string[],
  currentState?: any,
  incomingValue?: any,
): SchemaNode | null {
  let current: SchemaNode = { __kind: "submodel", schema };
  let currentVal: any = currentState;

  for (let i = 0; i < path.length; i++) {
    const segment = path[i];
    const isLastSegment = i === path.length - 1;

    if (typeof current === "function") return null;

    if (current.__kind === "submodel") {
      const next: SchemaNode | undefined = current.schema[segment];
      if (!next || typeof next === "function") return null;

      currentVal = currentVal?.[segment];

      if (next.__kind === "submodel_discriminated") {
        const typeTag: string | undefined =
          (isLastSegment ? incomingValue?.[next.discriminatorKey] : undefined) ??
          currentVal?.[next.discriminatorKey] ??
          next.defaultSchemaKey;
        const chosenSchema: ModelSchema | undefined = typeTag ? next.schemas[typeTag] : undefined;
        if (chosenSchema) {
          current = { __kind: "submodel", schema: chosenSchema };
        } else if (isLastSegment) {
          current = next;
        } else {
          return null;
        }
      } else {
        current = next;
      }
    } else if (current.__kind === "record") {
      current = { __kind: "submodel", schema: current.itemSchema };
      currentVal = currentVal?.[segment];
    } else if (current.__kind === "record_discriminated") {
      const typeTag: string | undefined =
        (isLastSegment ? incomingValue?.[current.discriminatorKey] : undefined) ??
        currentVal?.[segment]?.[current.discriminatorKey];
      const itemSchema: ModelSchema | undefined = typeTag ? current.schemas[typeTag] : undefined;
      if (itemSchema) {
        current = { __kind: "submodel", schema: itemSchema };
      } else {
        return null;
      }
      currentVal = currentVal?.[segment];
    } else {
      return null; // Cannot traverse below a leaf node
    }
  }
  return current;
}

// ============================================================================
//     --- FLATTENING / UPDATING STATE ---
// ============================================================================

/**
 * Constructs a fresh, plain initial state object from a `ModelSchema` definition.
 *
 * This function is used by `createNeoscopeStore` upon store creation/reset and by `deserializeNode`
 * to populate missing keys when instantiating new submodels or discriminated variants.
 *
 * @param schema - The `ModelSchema` to instantiate.
 * @returns A plain state object initialized with all schema defaults (excluding action methods).
 */
export function buildInitialState<S extends ModelSchema>(schema: S): InferModel<S> {
  const state: any = {};
  for (const [key, node] of Object.entries(schema)) {
    if (typeof node === "function") continue;

    if (node.__kind === "field") {
      state[key] = typeof node.default === "function" ? (node.default as () => any)() : structuredClone(node.default);
    } else if (node.__kind === "cached_field") {
      state[key] = { __isCacheKey: true, key: "", schema: node } satisfies CacheKey;
    } else if (node.__kind === "submodel") {
      state[key] = buildInitialState(node.schema);
    } else if (node.__kind === "submodel_discriminated") {
      const initialKey = node.defaultSchemaKey ?? (Object.keys(node.schemas)[0] as keyof typeof node.schemas);
      const chosenSchema = initialKey ? node.schemas[initialKey] : undefined;
      state[key] = chosenSchema ? buildInitialState(chosenSchema) : null;
    } else if (node.__kind === "record") {
      state[key] = structuredClone(node.default);
    } else if (node.__kind === "record_discriminated") {
      state[key] = structuredClone(node.default);
    } else if (node.__kind === "private_field") {
      state[key] = typeof node.default === "function" ? (node.default as () => any)() : node.default;
    }
  }
  return state;
}

/**
 * Recursively converts raw Python/JSON payloads into typed Frontend state values according to `node`.
 *
 * This function is used by `applyUpdates` (and recursively for nested `submodel` and `record` entries)
 * to run custom `field` deserializers, wrap `"rsc::..."` keys or inline binary payloads into `CacheKey`
 * objects, and instantiate default fields for newly received submodels.
 *
 * @param node - The `SchemaNode` describing the expected value structure.
 * @param rawValue - The incoming serialized value from Python.
 * @returns The deserialized Frontend state value.
 */
export function deserializeNode(node: SchemaNode, rawValue: any): any {
  if (typeof node === "function") return rawValue;

  switch (node.__kind) {
    case "field":
      return node.deserialize ? node.deserialize(rawValue) : rawValue;

    case "cached_field":
      if (typeof rawValue === "string" && rawValue.startsWith("rsc::")) {
        return {
          __isCacheKey: true,
          key: rawValue,
          schema: node,
        } satisfies CacheKey;
      }
      if (rawValue === null || rawValue === undefined || rawValue === "") {
        return {
          __isCacheKey: true,
          key: "",
          schema: node,
        } satisfies CacheKey;
      }
      return {
        __isCacheKey: true,
        key: "",
        schema: node,
        hasInlineValue: true,
        inlineValue: node.deserialize ? node.deserialize(rawValue) : rawValue,
      } satisfies CacheKey;

    case "submodel":
      const base = buildInitialState(node.schema);
      if (rawValue && typeof rawValue === "object") {
        for (const [k, childNode] of Object.entries(node.schema) as [string, SchemaNode][]) {
          if (typeof childNode !== "function" && k in rawValue) {
            base[k] = deserializeNode(childNode, rawValue[k]);
          }
        }
      }
      return base;

    case "submodel_discriminated":
      if (rawValue && typeof rawValue === "object") {
        const typeTag = rawValue[node.discriminatorKey] ?? node.defaultSchemaKey;
        const targetSchema = typeTag ? node.schemas[typeTag] : undefined;
        if (targetSchema) {
          return deserializeNode({ __kind: "submodel", schema: targetSchema }, rawValue);
        }
      }
      return rawValue;

    case "record":
      const out: Record<string, any> = {};
      if (rawValue && typeof rawValue === "object") {
        const itemNode: SubModelDef<any> = { __kind: "submodel", schema: node.itemSchema };
        for (const [dictKey, dictRaw] of Object.entries(rawValue)) {
          out[dictKey] = deserializeNode(itemNode, dictRaw);
        }
      }
      return out;

    case "record_discriminated":
      const outDiscriminated: Record<string, any> = {};
      if (rawValue && typeof rawValue === "object") {
        for (const [dictKey, dictRaw] of Object.entries(rawValue) as [string, any][]) {
          outDiscriminated[dictKey] = dictRaw;
          if (!dictRaw || typeof dictRaw !== "object") continue;

          const typeTag: string | undefined = dictRaw[node.discriminatorKey];
          if (!typeTag) continue;

          const itemSchema: ModelSchema | undefined = node.schemas[typeTag];
          if (!itemSchema) continue;

          const itemNode: SubModelDef<any> = { __kind: "submodel", schema: itemSchema };
          outDiscriminated[dictKey] = deserializeNode(itemNode, dictRaw);
        }
      }
      return outDiscriminated;

    default:
      return rawValue;
  }
}

/**
 * Recursively converts Frontend state values into JSON-serializable payloads for Python synchronization.
 *
 * This function is used by `computeStateDiff` when emitting Frontend-initiated state mutations back to
 * Python, invoking custom `field` serializers, extracting `.key` strings from `cached_field` entries,
 * and omitting client-only `private_field` properties.
 *
 * @param node - The `SchemaNode` describing the value structure.
 * @param value - The Frontend state value to serialize.
 * @returns A Python-compatible serialized representation.
 */
export function serializeNode(node: SchemaNode, value: any): any {
  if (typeof node === "function") return value;

  switch (node.__kind) {
    case "field":
      return node.serialize ? node.serialize(value) : value;

    case "cached_field":
      return value?.key ?? "";

    case "submodel":
      const out: Record<string, any> = {};
      for (const [k, childNode] of Object.entries(node.schema) as [string, SchemaNode][]) {
        if (typeof childNode !== "function" && childNode.__kind !== "private_field" && k in value)
          out[k] = serializeNode(childNode, value[k]);
      }
      return out;

    case "submodel_discriminated":
      const typeTag = value?.[node.discriminatorKey] ?? node.defaultSchemaKey;
      const targetSchema = typeTag ? node.schemas[typeTag] : undefined;
      if (targetSchema) return serializeNode({ __kind: "submodel", schema: targetSchema }, value);
      return value;

    case "record":
      const outRecord: Record<string, any> = {};
      const itemNode: SubModelDef<any> = { __kind: "submodel", schema: node.itemSchema };
      for (const [dictKey, dictVal] of Object.entries(value) as [string, any][]) {
        outRecord[dictKey] = serializeNode(itemNode, dictVal);
      }
      return outRecord;

    case "record_discriminated":
      const outRecordDiscriminated: Record<string, any> = {};
      for (const [dictKey, dictVal] of Object.entries(value)) {
        if (!dictVal || typeof dictVal !== "object") {
          outRecordDiscriminated[dictKey] = dictVal;
          continue;
        }

        const typeTag = (dictVal as Record<string, any>)[node.discriminatorKey];
        const itemSchema = typeTag ? node.schemas[typeTag] : undefined;
        if (itemSchema) {
          const itemNode: SubModelDef<any> = { __kind: "submodel", schema: itemSchema };
          outRecordDiscriminated[dictKey] = serializeNode(itemNode, dictVal);
        } else {
          outRecordDiscriminated[dictKey] = dictVal;
        }
      }
      return outRecordDiscriminated;

    default:
      return value;
  }
}

/**
 * Applies a flat dictionary of Python-to-Frontend state updates (`"a.b.c": rawValue`) immutably onto `currentState`.
 *
 * This function is used by the widget transport bridge whenever Python pushes state patches, handling
 * `__deleted__` markers for removed dictionary entries, skipping redundant `cached_field` keys and
 * `private_field` paths, and structurally cloning only modified branches.
 *
 * @param schema - Root `ModelSchema` of the store.
 * @param currentState - Current store state before applying the patch.
 * @param updates - Flat map of dot-separated paths to incoming raw values.
 * @returns An object `{ nextState, hasChanges }` indicating whether the store state actually changed.
 */
export function applyUpdates<State extends Record<string, any>>(
  schema: ModelSchema,
  currentState: State,
  updates: Record<string, any>,
): { nextState: State; hasChanges: boolean } {
  let nextState: any = { ...currentState };
  let hasChanges = false;

  for (const [flatKey, rawValue] of Object.entries(updates)) {
    if (flatKey === "__version__") continue;
    const parts = flatKey.split(".");
    const parentParts = parts.slice(0, -1);
    const targetKey = parts[parts.length - 1];

    // 1. Explicit deletion of a key in a Record
    if (isDeletedMarker(rawValue)) {
      let curr: any = nextState;
      let valid = true;
      for (const p of parentParts) {
        if (!curr || typeof curr !== "object" || !(p in curr)) {
          valid = false;
          break;
        }
        curr[p] = { ...curr[p] };
        curr = curr[p];
      }
      if (valid && curr && targetKey in curr) {
        delete curr[targetKey];
        hasChanges = true;
      }
      continue;
    }

    // 2. Full replacement of the target node
    const targetNode = resolveSchemaNode(schema, parts, nextState, rawValue);
    if (!targetNode || typeof targetNode === "function") continue;

    const deserializedValue = deserializeNode(targetNode, rawValue);

    let currNew: any = nextState;
    let currOld: any = currentState;
    for (const p of parentParts) {
      currNew[p] = currNew[p] && typeof currNew[p] === "object" ? { ...currNew[p] } : {};
      currNew = currNew[p];
      currOld = currOld?.[p];
    }

    const prevKey = currOld?.[targetKey];
    const isSameCacheKey =
      targetNode.__kind === "cached_field" &&
      !prevKey?.hasInlineValue &&
      !deserializedValue?.hasInlineValue &&
      prevKey?.key === deserializedValue?.key;

    if (!isSameCacheKey && currOld?.[targetKey] !== deserializedValue) {
      currNew[targetKey] = deserializedValue;
      hasChanges = true;
    }
  }

  return { nextState, hasChanges };
}

function isDeletedMarker(value: any): boolean {
  return value?.__deleted__ === true;
}
const DELETED_MARKER = { __deleted__: true };

// ============================================================================
//     --- STATE DIFF COMPUTATION ---
// ============================================================================
function isPathSyncDisabled(path: string, disabledPrefixes?: ReadonlySet<string>): boolean {
  if (!disabledPrefixes || disabledPrefixes.size === 0) return false;
  if (disabledPrefixes.has("") || disabledPrefixes.has(path)) return true;
  for (const prefix of disabledPrefixes) {
    if (prefix && path.startsWith(`${prefix}.`)) return true;
  }
  return false;
}

function mergeDisabledPrefixes(
  current: ReadonlySet<string> | undefined,
  rawList: unknown,
  basePrefix: string,
): ReadonlySet<string> | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) return current;
  const next = new Set(current);
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    next.add(basePrefix && item ? `${basePrefix}.${item}` : basePrefix || item);
  }
  return next;
}

/**
 * Computes a flat map of serialized changes (`path -> serializedValue`) between `prevState` and `nextState`.
 *
 * This function is used by the store subscription bridge to synchronize Frontend-initiated mutations
 * back to Python, emitting `__deleted__` markers for removed record keys while ignoring `private_field`,
 * `cached_field`, `event`, and `command` nodes.
 *
 * @param schema - The `ModelSchema` governing `prevState` and `nextState`.
 * @param prevState - Previous state snapshot.
 * @param nextState - Next state snapshot.
 * @param prefix - Accumulated dot-separated path prefix during recursion.
 * @param diff - Accumulator object collecting changed paths.
 * @returns The flat dictionary of serialized state diffs to send to Python.
 */
export function computeStateDiff(
  schema: ModelSchema,
  prevState: any,
  nextState: any,
  prefix = "",
  diff: Record<string, any> = {},
  disabledPrefixes?: ReadonlySet<string>,
): Record<string, any> {
  const activeDisabled = mergeDisabledPrefixes(disabledPrefixes, nextState?.disabled_frontend_sync, prefix);
  if (activeDisabled?.has("") || (prefix && isPathSyncDisabled(prefix, activeDisabled))) return diff;

  for (const [key, node] of Object.entries(schema)) {
    if (typeof node === "function" || key === "disabled_frontend_sync") continue;

    const path = prefix ? `${prefix}.${key}` : key;
    if (isPathSyncDisabled(path, activeDisabled)) continue;

    const prevVal = prevState?.[key];
    const nextVal = nextState?.[key];

    if (prevVal === nextVal) continue;

    if (
      node.__kind === "cached_field" ||
      node.__kind === "private_field" ||
      node.__kind === "event" ||
      node.__kind === "command"
    ) {
      // Events, commands, and cached resources are not synchronized as state diffs
      continue;
    } else if (node.__kind === "field") {
      diff[path] = serializeNode(node, nextVal);
    } else if (node.__kind === "submodel") {
      if (!prevVal || !nextVal) {
        diff[path] = serializeNode(node, nextVal);
      } else {
        computeStateDiff(node.schema, prevVal, nextVal, path, diff, activeDisabled);
      }
    } else if (node.__kind === "submodel_discriminated") {
      if (!prevVal || !nextVal) {
        diff[path] = serializeNode(node, nextVal);
      } else {
        const prevTag = prevVal[node.discriminatorKey];
        const nextTag = nextVal[node.discriminatorKey];
        if (prevTag !== nextTag) {
          diff[path] = serializeNode(node, nextVal);
        } else {
          const itemSchema = node.schemas[nextTag];
          if (itemSchema) {
            computeStateDiff(itemSchema, prevVal, nextVal, path, diff, activeDisabled);
          } else {
            diff[path] = serializeNode(node, nextVal);
          }
        }
      }
    } else if (node.__kind === "record") {
      if (!prevVal || !nextVal) {
        diff[path] = serializeNode(node, nextVal);
      } else {
        const itemNode: SubModelDef<any> = { __kind: "submodel", schema: node.itemSchema };
        for (const dictKey of Object.keys(prevVal)) {
          if (!(dictKey in nextVal)) {
            diff[`${path}.${dictKey}`] = DELETED_MARKER;
          }
        }
        for (const dictKey of Object.keys(nextVal)) {
          if (!(dictKey in prevVal)) {
            diff[`${path}.${dictKey}`] = serializeNode(itemNode, nextVal[dictKey]);
          } else if (prevVal[dictKey] !== nextVal[dictKey]) {
            computeStateDiff(
              node.itemSchema,
              prevVal[dictKey],
              nextVal[dictKey],
              `${path}.${dictKey}`,
              diff,
              activeDisabled,
            );
          }
        }
      }
    } else if (node.__kind === "record_discriminated") {
      if (!prevVal || !nextVal) {
        diff[path] = serializeNode(node, nextVal);
      } else {
        for (const dictKey of Object.keys(prevVal)) {
          if (!(dictKey in nextVal)) {
            diff[`${path}.${dictKey}`] = DELETED_MARKER;
          }
        }
        for (const dictKey of Object.keys(nextVal)) {
          const nextItem = nextVal[dictKey];
          const prevItem = prevVal[dictKey];
          const nextTag = nextItem?.[node.discriminatorKey];
          const prevTag = prevItem?.[node.discriminatorKey];
          const itemSchema = nextTag ? node.schemas[nextTag] : undefined;

          if (!itemSchema) {
            diff[`${path}.${dictKey}`] = nextItem;
            continue;
          }

          if (!(dictKey in prevVal) || prevTag !== nextTag) {
            const itemNode: SubModelDef<any> = { __kind: "submodel", schema: itemSchema };
            diff[`${path}.${dictKey}`] = serializeNode(itemNode, nextItem);
          } else if (prevItem !== nextItem) {
            computeStateDiff(itemSchema, prevItem, nextItem, `${path}.${dictKey}`, diff, activeDisabled);
          }
        }
      }
    }
  }
  return diff;
}

/**
 * Checks whether any property in `patch` differs from `prev` using `Object.is` reference equality.
 *
 * This function is used by `scopedSet` to short-circuit no-op state updates before calling `store.setState`.
 *
 * @param prev - Current submodel state object.
 * @param patch - Partial update object to compare against `prev`.
 * @returns `true` if at least one key in `patch` has a new value, `false` otherwise.
 */
function hasShallowDiff(prev: Record<string, any> | undefined, patch: Record<string, any>): boolean {
  if (!prev) return true;
  for (const key of Object.keys(patch)) {
    if (!Object.is(prev[key], patch[key])) return true;
  }
  return false;
}

// ============================================================================
//    --- CROSS-WIDGET STORE REGISTRY ---
// ============================================================================

export interface ExternalStoreHandle<Model extends Record<string, any> = Record<string, any>> {
  /** Root Zustand store of the host widget */
  store: NeoscopeStore<any>;
  /** Dot-separated prefix to the target sub-widget inside `store` (`""` if root widget) */
  prefix: string;
  /** Read current snapshot at `prefix` */
  get: () => Model | undefined;
  /** Update fields at `prefix` using the target store's own schema deserializers (safe across JS bundles) */
  set: (patch: Record<string, any>) => void;

  holdSync: () => () => void;
  releaseSync: () => void;
}

type RegistryListener = () => void;

interface WidgetRegistry {
  stores: Map<string, NeoscopeStore<any>>;
  listeners: Set<RegistryListener>;
}

function getWidgetRegistry(): WidgetRegistry {
  const globalObj = globalThis as Record<PropertyKey, unknown>;
  const KEY = Symbol.for("neoscope.widget_registry");
  if (!globalObj[KEY]) {
    globalObj[KEY] = { stores: new Map(), listeners: new Set() };
  }
  return globalObj[KEY] as WidgetRegistry;
}

function notifyRegistryListeners(): void {
  for (const listener of getWidgetRegistry().listeners) {
    listener();
  }
}

/** Register a root widget's `NeoscopeStore` in the global cross-widget registry. */
export function registerWidgetStore(widgetId: string, store: NeoscopeStore<any>): () => void {
  const { stores } = getWidgetRegistry();
  stores.set(widgetId, store);
  notifyRegistryListeners();

  // Also notify ONLY when the set of embedded child widget_ids changes (added/removed)
  const getChildWidgetIds = (state: any): string => {
    const widgets = state?.widgets;
    if (!widgets || typeof widgets !== "object") return "";
    return Object.entries(widgets)
      .map(([k, v]: [string, any]) => `${k}:${v?.widget_id ?? ""}`)
      .join(",");
  };

  let prevChildIds = getChildWidgetIds(store.getState());
  const unsub = store.subscribe((state) => {
    const nextChildIds = getChildWidgetIds(state);
    if (nextChildIds !== prevChildIds) {
      prevChildIds = nextChildIds;
      notifyRegistryListeners();
    }
  });

  return () => {
    unsub();
    if (stores.get(widgetId) === store) {
      stores.delete(widgetId);
      notifyRegistryListeners();
    }
  };
}

export function findWidgetHandle<Model extends Record<string, any>>(
  widgetId: string,
): ExternalStoreHandle<Model> | null {
  const { stores } = getWidgetRegistry();

  const buildHandle = (store: NeoscopeStore<any>, prefix: string): ExternalStoreHandle<Model> => {
    const parts = prefix ? prefix.split(".") : [];
    return {
      store,
      prefix,
      get: () => {
        let curr: any = store.getState();
        for (const p of parts) curr = curr?.[p];
        return curr as Model | undefined;
      },
      set: (patch: Record<string, any>) => {
        const flatUpdates: Record<string, any> = {};
        for (const [k, v] of Object.entries(patch)) {
          flatUpdates[prefix ? `${prefix}.${k}` : k] = v;
        }
        const { nextState, hasChanges } = applyUpdates(store.schema, store.getState(), flatUpdates);
        if (hasChanges) {
          store.setState(nextState);
        }
      },
      holdSync: () => store.holdSync(),
      releaseSync: () => store.releaseSync(),
    };
  };

  // 1. Direct match on a root widget store
  const directStore = stores.get(widgetId);
  if (directStore) return buildHandle(directStore, "");

  // 2. Search inside container widgets (e.g. Mosaic.widgets)
  for (const rootStore of stores.values()) {
    const widgets = (rootStore.getState() as Record<string, any>).widgets;
    if (widgets && typeof widgets === "object") {
      for (const [key, child] of Object.entries(widgets)) {
        if ((child as Record<string, any>)?.widget_id === widgetId) {
          return buildHandle(rootStore, `widgets.${key}`);
        }
      }
    }
  }

  return null;
}

/**
 * Subscribe to another mounted Neoscope widget (standalone or embedded inside a Mosaic) by its `widget_id`.
 * Automatically updates if the target widget mounts after the inspector widget.
 */
export function useExternalWidget<Model extends Record<string, any> = Record<string, any>>(
  widgetId: string | null | undefined,
): ExternalStoreHandle<Model> | null {
  const [registryTick, forceUpdate] = React.useReducer((c) => c + 1, 0);

  React.useEffect(() => {
    if (!widgetId) return;
    const { listeners } = getWidgetRegistry();
    listeners.add(forceUpdate);
    return () => {
      listeners.delete(forceUpdate);
    };
  }, [widgetId]);

  return React.useMemo(() => {
    if (!widgetId) return null;
    return findWidgetHandle<Model>(widgetId);
  }, [widgetId, registryTick]);
}
