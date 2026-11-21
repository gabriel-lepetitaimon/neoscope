import * as React from "react";
import { create, StoreApi, UseBoundStore } from "zustand";
import { CachedFieldDef, CacheKey, NeoscopeTransport } from "./resourceCache";

export type { CachedFieldDef, CacheKey, NeoscopeTransport };

// ============================================================================
//   --- NEOSCOPE STORE FACTORY ---
// ============================================================================
type NeoscopeStoreOptions<
  Model extends Record<string, any>,
  ActionsList extends Record<string, (...args: any[]) => any>,
> = {
  actions?: Actions<Model, ActionsList>;
};

export type CommandHook<Fn extends (...args: any[]) => any> = (handler: Fn) => void;

export function createNeoscopeStore<
  S extends ModelSchema,
  ActionsList extends Record<string, (...args: any[]) => any> = {},
>(
  schema: S,
  options?: NeoscopeStoreOptions<InferModel<S>, ActionsList>,
): [NeoscopeStoreFactory<InferModel<S>, ActionsList>, UseNeoscopeBoundStore<InferModel<S> & ActionsList>] {
  type Model = InferModel<S>;

  // 1. Factory function that creates a new isolated store instance
  const createStoreInstance = (emitEvent?: EventEmitter): NeoscopeStore<Model, ActionsList> => {
    const actions: Actions<Model, ActionsList> = options?.actions ?? (() => ({}) as ActionsList);
    const initialState = buildInitialState(schema);
    const commandHandlers = new Map<string, (...args: any[]) => any>();
    const commandHooks = new Map<string, CommandHook<any>>();

    const store = create<Model & ActionsList>((set) => ({
      ...initialState,
      ...actions(
        set as (partial: Model | Partial<Model> | ((state: Model) => Model | Partial<Model>), replace?: false) => void,
      ),
    })) as NeoscopeStore<Model, ActionsList>;

    store.schema = schema;
    store.initialState = () => buildInitialState(schema);
    store.emitEvent = emitEvent;

    store.registerCommand = (name, handler) => {
      commandHandlers.set(name, handler);
      return () => {
        if (commandHandlers.get(name) === handler) {
          commandHandlers.delete(name);
        }
      };
    };

    store.dispatchCommand = (name, args = [], kwargs) => {
      const handler = commandHandlers.get(name);
      if (!handler) {
        console.warn(`[Neoscope] No handler registered for command "${name}".`);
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

    return store;
  };

  // 2. Hook that consumes the store provided by the React context
  const useScopedStore: UseNeoscopeBoundStore<Model & ActionsList> = <U>(
    selector?: (state: Model & ActionsList) => U,
  ) => {
    const ctx = React.useContext(NeoscopeStoreContext);
    if (!ctx) throw new Error("This hook must be used within a NeoscopeStoreContext provider.");
    const { store } = ctx;

    const rootNode: SubModelDef<S> = { __kind: "submodel", schema };
    const wrapWithProxy = (state: any) => createScopedProxy(rootNode, state, "", store);

    return selector ? store((state) => selector(wrapWithProxy(state))) : wrapWithProxy(store());
  };

  return [createStoreInstance, useScopedStore];
}

function createScopedProxy(node: SchemaNode, targetObj: any, prefix: string, store: NeoscopeStore<any, any>): any {
  if (!targetObj || typeof targetObj !== "object") return targetObj;

  return new Proxy(targetObj, {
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
        (childNode.__kind === "submodel" ||
          childNode.__kind === "submodel_discriminated" ||
          childNode.__kind === "record" ||
          childNode.__kind === "record_discriminated")
      ) {
        return createScopedProxy(childNode, rawVal, path, store);
      }

      return rawVal;
    },
  });
}

// === STORE TYPE ===
export type NeoscopeStore<
  Model extends Record<string, any>,
  ActionsList extends Record<string, (...args: any[]) => any>,
> = UseBoundStore<StoreApi<Model & ActionsList>> & StoreExtensions<Model>;

// --- Actions & Events ---
export type Actions<Model extends Record<string, any>, ActionsList extends Record<string, (...args: any[]) => any>> = (
  set: (partial: Model | Partial<Model> | ((state: Model) => Model | Partial<Model>), replace?: false) => void,
) => ActionsList;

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
}

// === NeoscopeStoreFactory ===
export type NeoscopeStoreFactory<
  Model extends Record<string, any>,
  ActionsList extends Record<string, (...args: any[]) => any>,
> = (emitEvent?: EventEmitter) => NeoscopeStore<Model, ActionsList>;

export interface NeoscopeContextValue {
  store: NeoscopeStore<any, any>;
  transport: NeoscopeTransport;
}

export const NeoscopeStoreContext = React.createContext<NeoscopeContextValue | null>(null);

export interface UseNeoscopeBoundStore<State> {
  (): State;
  <U>(selector: (state: State) => U): U;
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

export type SchemaNode =
  | FieldDef<any>
  | CachedFieldDef<any>
  | EventDef<any>
  | CommandDef<any>
  | SubModelDef<any>
  | SubModelDiscriminatedDef<any, any>
  | RecordDef<any>
  | RecordDiscriminatedDef<any, any>;

export type ModelSchema = { [key: string]: SchemaNode };

/** Declare a standard synchronized field in the model */
export function field<T>(
  defaultValue: T | (() => T),
  opts?: { serialize?: Serializer<T>; deserialize?: Deserializer<T> },
): FieldDef<T> {
  return { __kind: "field", default: defaultValue, ...opts };
}

/** Declare a read-only cached heavy resource field in the model (no serializer since frontend cannot mutate it) */
export function cachedField<T>(
  defaultValue: T | (() => T),
  opts?: { deserialize?: Deserializer<T> },
): CachedFieldDef<T> {
  return { __kind: "cached_field", default: defaultValue, ...opts };
}

/** Declare an event callback emitted from Frontend -> Python */
export function event<Fn extends (...args: any[]) => void>(): EventDef<Fn> {
  return { __kind: "event" };
}

/** Declare an imperative command invoked from Python -> Frontend */
export function command<Fn extends (...args: any[]) => any>(): CommandDef<Fn> {
  return { __kind: "command" };
}

/** Declare a field referencing another model as a submodel */
export function subModel<S extends ModelSchema>(schema: S): SubModelDef<S> {
  return { __kind: "submodel", schema };
}

/** Declare a field referencing a discriminated submodel that can vary according to a discriminator key */
export function subModelDiscriminated<D extends string, M extends Record<string, ModelSchema>>(
  discriminatorKey: D,
  schemas: M,
  defaultSchemaKey?: keyof M,
): SubModelDiscriminatedDef<D, M> {
  const initialKey = defaultSchemaKey ?? (Object.keys(schemas)[0] as keyof M | undefined);
  return {
    __kind: "submodel_discriminated",
    discriminatorKey,
    schemas,
    defaultSchemaKey: initialKey,
  };
}

/** Declare a field that is a dictionary of submodels */
export function recordOf<S extends ModelSchema>(
  itemSchema: S,
  defaultValue: Record<string, InferModel<S>> = {},
): RecordDef<S> {
  return { __kind: "record", itemSchema, default: defaultValue };
}

/** Declare a field that is a dictionary of discriminated submodels */
export function recordOfDiscriminated<D extends string, M extends Record<string, ModelSchema>>(
  discriminatorKey: D,
  schemas: M,
  defaultValue: Record<string, InferUnionModel<M>> = {},
): RecordDiscriminatedDef<D, M> {
  return {
    __kind: "record_discriminated",
    discriminatorKey,
    schemas,
    default: defaultValue,
  };
}

/** Union of inferred models for a dictionary of schemas */
export type InferUnionModel<M extends Record<string, ModelSchema>> = {
  [K in keyof M]: InferModel<M[K]>;
}[keyof M];

/** Automatic type inference for the state of a model based on its schema */
export type InferModel<S extends ModelSchema> = {
  [K in keyof S]: S[K] extends FieldDef<infer T>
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
                  : never;
};

/** Automatic type inference for useNeoscopeStore of a Model schema */
export type UseModelSchema<S extends ModelSchema> = UseNeoscopeBoundStore<InferModel<S> & Actions<any, any>>;

/** Resolve a schema node based on a path of keys */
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

    if (current.__kind === "submodel") {
      const next: SchemaNode | undefined = current.schema[segment];
      if (!next) return null;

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

/** Build the initial state of the zustand store based on the schema */
export function buildInitialState<S extends ModelSchema>(schema: S): InferModel<S> {
  const state: any = {};
  for (const [key, node] of Object.entries(schema)) {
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
    }
  }
  return state;
}

/** Recursively deserialize a raw value according to the corresponding schema node */
export function deserializeNode(node: SchemaNode, rawValue: any): any {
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
          if (k in rawValue) {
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

/** Recursively serialize a state value according to the corresponding schema node */
export function serializeNode(node: SchemaNode, value: any): any {
  switch (node.__kind) {
    case "field":
      return node.serialize ? node.serialize(value) : value;

    case "cached_field":
      return value?.key ?? "";

    case "submodel":
      const out: Record<string, any> = {};
      for (const [k, childNode] of Object.entries(node.schema) as [string, SchemaNode][]) {
        if (k in value) {
          out[k] = serializeNode(childNode, value[k]);
        }
      }
      return out;

    case "submodel_discriminated":
      const typeTag = value?.[node.discriminatorKey] ?? node.defaultSchemaKey;
      const targetSchema = typeTag ? node.schemas[typeTag] : undefined;
      if (targetSchema) {
        return serializeNode({ __kind: "submodel", schema: targetSchema }, value);
      }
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

/** Update state with incoming flat patches */
export function applyUpdates<S extends ModelSchema>(
  schema: S,
  currentState: InferModel<S>,
  updates: Record<string, any>,
): { nextState: InferModel<S>; hasChanges: boolean } {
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
    if (!targetNode) continue;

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

/** Compute flat state diff for frontend -> Python synchronization */
export function computeStateDiff(
  schema: ModelSchema,
  prevState: any,
  nextState: any,
  prefix = "",
  diff: Record<string, any> = {},
): Record<string, any> {
  for (const [key, node] of Object.entries(schema)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const prevVal = prevState?.[key];
    const nextVal = nextState?.[key];

    if (prevVal === nextVal) continue;

    if (node.__kind === "cached_field" || node.__kind === "event" || node.__kind === "command") {
      // Events, commands, and cached resources are not synchronized as state diffs
      continue;
    } else if (node.__kind === "field") {
      diff[path] = serializeNode(node, nextVal);
    } else if (node.__kind === "submodel") {
      if (!prevVal || !nextVal) {
        diff[path] = serializeNode(node, nextVal);
      } else {
        computeStateDiff(node.schema, prevVal, nextVal, path, diff);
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
            computeStateDiff(itemSchema, prevVal, nextVal, path, diff);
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
            computeStateDiff(node.itemSchema, prevVal[dictKey], nextVal[dictKey], `${path}.${dictKey}`, diff);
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
            computeStateDiff(itemSchema, prevItem, nextItem, `${path}.${dictKey}`, diff);
          }
        }
      }
    }
  }
  return diff;
}
