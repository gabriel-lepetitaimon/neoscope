from __future__ import annotations

import threading
import types
import uuid
import weakref
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any, TypeAliasType, Union, get_args, get_origin

import pydantic
from pydantic import GetCoreSchemaHandler
from pydantic_core import CoreSchema, core_schema
import pydantic_core

RSC_PREFIX = "rsc::"


@dataclass
class ResourceEntry:
    key: str
    data: bytes | None = None
    value: Any = None
    # Holds either a lazy factory `() -> (raw_val, typed_val, raw_bytes)` before materialization,
    # or a `weakref.ref` to the original unvalidated source object after materialization.
    source: Callable[[], tuple[Any, Any, bytes]] | weakref.ref[Any] | None = None


class ResourceManager:
    """Application-wide singleton managing heavy binary resources with source-identity deduplication,
    reference counting, lazy preload factories, and an LRU eviction grace cache.
    """

    _instance: ResourceManager | None = None
    _MAX_EVICTED_CACHE = 32

    def __init__(self) -> None:
        self._store: dict[str, ResourceEntry] = {}
        self._ref_counts: dict[str, int] = {}
        self._eviction_queue: OrderedDict[str, None] = OrderedDict()
        # Maps id(raw_obj) -> key for O(1) lookup before Pydantic validation
        self._source_index: dict[int, str] = {}
        self._locks: dict[str, threading.Lock] = {}
        self._manager_lock = threading.Lock()
        self._preload_listeners: list[tuple[weakref.ref[Any], Callable[[str], None]]] = []

    @classmethod
    def get(cls) -> ResourceManager:
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def _retain(self, key: str) -> None:
        self._eviction_queue.pop(key, None)
        self._ref_counts[key] = self._ref_counts.get(key, 0) + 1

    def _bind_source_ref(self, entry: ResourceEntry, raw_obj: Any) -> None:
        """Attach a weakref to `raw_obj` on `entry.source` and index it by `id(raw_obj)`."""
        if raw_obj is None:
            entry.source = None
            return
        obj_id = id(raw_obj)

        def _on_collected(_ref: weakref.ref[Any], oid: int = obj_id, k: str = entry.key) -> None:
            with self._manager_lock:
                if self._source_index.get(oid) == k:
                    self._source_index.pop(oid, None)

        try:
            entry.source = weakref.ref(raw_obj, _on_collected)
            self._source_index[obj_id] = entry.key
        except TypeError:
            # Object type does not support weak references (e.g., dict, list, int)
            entry.source = None

    def lookup_by_source(self, raw_obj: Any) -> tuple[ResourceHandle, Any] | None:
        """Return `(handle, cached_typed_value)` if `raw_obj` is already registered and alive."""
        if raw_obj is None:
            return None
        obj_id = id(raw_obj)
        with self._manager_lock:
            key = self._source_index.get(obj_id)
            if key is None:
                return None
            entry = self._store.get(key)
            if entry is None or not isinstance(entry.source, weakref.ref) or entry.source() is not raw_obj:
                self._source_index.pop(obj_id, None)
                return None
            self._retain(key)
            return ResourceHandle(key=key, manager=self), entry.value

    def on_preload(self, model: Any, callback: Callable[[str], None]) -> None:
        """Subscribe a widget callback to preload events triggered on `model` or any of its descendants."""
        model_ref = weakref.ref(model, lambda _r: self._cleanup_dead_listeners())
        self._preload_listeners.append((model_ref, callback))

    def _cleanup_dead_listeners(self) -> None:
        self._preload_listeners = [(ref, cb) for ref, cb in self._preload_listeners if ref() is not None]

    def _dispatch_preload(self, owner: Any, key: str) -> None:
        """Notify widgets bound to the root model of `owner` to start streaming `key`."""
        root = owner.root_parent() if hasattr(owner, "root_parent") else owner
        self._cleanup_dead_listeners()
        for model_ref, cb in self._preload_listeners:
            target = model_ref()
            if target is root:
                cb(key)
                break

    def register[U](self, raw_obj: Any, typed_val: U, serializer: Callable[[U], bytes]) -> ResourceHandle:
        """Register a validated object and index its unvalidated `raw_obj` source."""
        key = f"{RSC_PREFIX}{uuid.uuid4().hex}"
        raw_bytes = serializer(typed_val)
        entry = ResourceEntry(key=key, data=raw_bytes, value=typed_val)
        with self._manager_lock:
            self._store[key] = entry
            self._retain(key)
            self._bind_source_ref(entry, raw_obj)
        return ResourceHandle(key=key, manager=self)

    def preload[U](
        self,
        raw_obj_or_factory: Any,
        owner: Any,
        validator: Callable[[Any], U],
        serializer: Callable[[U], bytes],
    ) -> tuple[ResourceHandle, Any]:
        """Register a raw object or lazy factory for preloading and return `(handle, typed_val_or_None)`."""
        if not callable(raw_obj_or_factory):
            if (existing := self.lookup_by_source(raw_obj_or_factory)) is not None:
                return existing
            typed_val = validator(raw_obj_or_factory)
            handle = self.register(raw_obj_or_factory, typed_val, serializer)
            if owner is not None:
                self._dispatch_preload(owner, handle.key)
            return handle, typed_val

        key = f"{RSC_PREFIX}{uuid.uuid4().hex}"

        def _materialize() -> tuple[Any, U, bytes]:
            raw_val = raw_obj_or_factory()
            typed_val = validator(raw_val)
            raw_bytes = serializer(typed_val)
            return raw_val, typed_val, raw_bytes

        entry = ResourceEntry(key=key, source=_materialize)
        with self._manager_lock:
            self._store[key] = entry
            self._retain(key)
            self._locks[key] = threading.Lock()

        handle = ResourceHandle(key=key, manager=self)
        if owner is not None:
            self._dispatch_preload(owner, key)
        return handle, None

    def materialize_resource(self, key: str) -> ResourceEntry | None:
        """Resolve lazy factory in `entry.source` if not yet materialized, then replace `source` with a weakref."""
        with self._manager_lock:
            entry = self._store.get(key)
            lock = self._locks.get(key)

        if entry is None:
            return None
        if entry.data is not None or entry.source is None or isinstance(entry.source, weakref.ref):
            return entry

        if lock is not None:
            with lock:
                if entry.data is None and entry.source is not None and not isinstance(entry.source, weakref.ref):
                    raw_val, typed_val, raw_bytes = entry.source()
                    entry.value = typed_val
                    entry.data = raw_bytes
                    with self._manager_lock:
                        self._bind_source_ref(entry, raw_val)
                        self._locks.pop(key, None)
        return entry

    def acquire(self, key: str) -> ResourceHandle | None:
        """Increment reference count for an existing key."""
        with self._manager_lock:
            if key not in self._store:
                return None
            self._retain(key)
        return ResourceHandle(key=key, manager=self)

    def release(self, key: str) -> None:
        """Decrement reference count and move to LRU grace cache when no handles remain."""
        with self._manager_lock:
            count = self._ref_counts.get(key, 0) - 1
            if count <= 0:
                self._ref_counts.pop(key, None)
                if key in self._store:
                    self._eviction_queue[key] = None
                    self._eviction_queue.move_to_end(key)
                    while len(self._eviction_queue) > self._MAX_EVICTED_CACHE:
                        oldest_key, _ = self._eviction_queue.popitem(last=False)
                        evicted = self._store.pop(oldest_key, None)
                        self._locks.pop(oldest_key, None)
                        if evicted is not None and isinstance(evicted.source, weakref.ref):
                            src_obj = evicted.source()
                            if src_obj is not None and self._source_index.get(id(src_obj)) == oldest_key:
                                self._source_index.pop(id(src_obj), None)
            else:
                self._ref_counts[key] = count

    def get_resource(self, key: str) -> ResourceEntry | None:
        return self.materialize_resource(key)


class ResourceHandle:
    """RAII handle keeping a resource alive in ResourceManager as long as referenced."""

    def __init__(self, key: str, manager: ResourceManager) -> None:
        self.key = key
        self._manager = manager

    def __del__(self) -> None:
        self._manager.release(self.key)


class _CachedValue:
    """Wrapper binding a validated (or lazy) Python object to its ResourceHandle.

    Returned by `BaseModel.preload(...)` and directly assignable to `CachedResource[T]` fields.
    """

    def __init__(self, value: Any, handle: ResourceHandle) -> None:
        self._value = value
        self.handle = handle

    @property
    def key(self) -> str:
        return self.handle.key

    @property
    def value(self) -> Any:
        if self._value is None:
            entry = ResourceManager.get().materialize_resource(self.handle.key)
            if entry is not None:
                self._value = entry.value
        return self._value


class _CachedResourceMarker:
    """Pydantic v2 metadata hook wrapping any type T into a ResourceManager-backed field."""

    def __init__(self) -> None:
        # Map source_type -> preload_fn to support shared instances via PEP 695 TypeAliasType
        self._preload_fns: dict[Any, Callable[[Any, Any], _CachedValue | None]] = {}

    def __get_pydantic_core_schema__(self, source_type: Any, handler: GetCoreSchemaHandler) -> CoreSchema:
        inner_schema = handler(source_type)
        inner_validator: pydantic_core.SchemaValidator | None = None
        inner_serializer: pydantic_core.SchemaSerializer | None = None

        def _get_codecs() -> tuple[pydantic_core.SchemaValidator, pydantic_core.SchemaSerializer]:
            nonlocal inner_validator, inner_serializer
            if inner_validator is None or inner_serializer is None:
                resolved = handler.resolve_ref_schema(inner_schema)
                inner_validator = pydantic_core.SchemaValidator(resolved)
                inner_serializer = pydantic_core.SchemaSerializer(resolved)
            return inner_validator, inner_serializer

        def _to_bytes(typed_val: Any) -> bytes:
            _, ser = _get_codecs()
            serialized = ser.to_python(typed_val)
            if isinstance(serialized, bytes):
                return serialized
            if isinstance(serialized, str):
                return serialized.encode("utf-8")
            return ser.to_json(typed_val)

        def _validate(val: Any, validator: core_schema.ValidatorFunctionWrapHandler) -> _CachedValue | None:
            if val is None:
                return None
            if isinstance(val, _CachedValue):
                shared_handle = ResourceManager.get().acquire(val.key) or val.handle
                return _CachedValue(val._value, shared_handle)

            # Fast path: bypass Pydantic validation & serialization if raw `val` is already indexed
            if (existing := ResourceManager.get().lookup_by_source(val)) is not None:
                handle, cached_val = existing
                return _CachedValue(cached_val, handle)

            typed_val = validator(val)
            handle = ResourceManager.get().register(val, typed_val, _to_bytes)
            return _CachedValue(typed_val, handle)

        def _preload(raw_val: Any, owner: Any) -> _CachedValue | None:
            if raw_val is None:
                return None
            if isinstance(raw_val, _CachedValue):
                return raw_val
            val_codec, _ = _get_codecs()
            handle, typed_val = ResourceManager.get().preload(raw_val, owner, val_codec.validate_python, _to_bytes)
            return _CachedValue(typed_val, handle)

        self._preload_fns[source_type] = _preload

        def _serialize(wrapper: _CachedValue | None, info: core_schema.SerializationInfo) -> Any:
            if wrapper is None:
                return None
            if info.context and info.context.get("inline_resources"):
                _, ser = _get_codecs()
                return ser.to_python(wrapper.value, mode="json")
            return wrapper.key

        return core_schema.no_info_wrap_validator_function(
            _validate,
            inner_schema,
            serialization=core_schema.plain_serializer_function_ser_schema(
                _serialize,
                info_arg=True,
                when_used="json",
            ),
        )

    def preload_for_type(self, source_type: Any, raw_val: Any, owner: Any) -> _CachedValue | None:
        def _unwrap(tp: Any) -> Any:
            while True:
                if isinstance(tp, TypeAliasType):
                    tp = tp.__value__
                elif get_origin(tp) is Annotated:
                    tp = get_args(tp)[0]
                else:
                    return tp

        preload_fn = self._preload_fns.get(source_type)
        if preload_fn is None:
            unwrapped_query = _unwrap(source_type)
            preload_fn = next(
                (fn for tp, fn in self._preload_fns.items() if _unwrap(tp) == unwrapped_query),
                None,
            )
        if preload_fn is None and len(self._preload_fns) == 1:
            preload_fn = next(iter(self._preload_fns.values()))
        if preload_fn is None:
            raise TypeError(f"No preload handler registered for type {source_type!r}")
        return preload_fn(raw_val, owner)


if TYPE_CHECKING:
    type CachedResource[T] = T
else:
    type CachedResource[T] = Annotated[T, _CachedResourceMarker()]


def to_cached_annotation(field_info: pydantic.fields.FieldInfo) -> _CachedResourceMarker | None:
    """Extract the _CachedResourceMarker from a Pydantic FieldInfo, unwrapping TypeAliasType, Annotated, and Union."""
    marker = next((m for m in field_info.metadata if isinstance(m, _CachedResourceMarker)), None)
    if marker is not None:
        return marker

    def _find_in_type(tp: Any) -> _CachedResourceMarker | None:
        if isinstance(tp, _CachedResourceMarker):
            return tp
        if isinstance(tp, TypeAliasType):
            return _find_in_type(tp.__value__)

        origin = get_origin(tp)
        # Parameterized PEP 695 generic alias (e.g., CachedResource[ImageField]) has a TypeAliasType as origin
        if isinstance(origin, TypeAliasType):
            res = _find_in_type(origin.__value__)
            if res is not None:
                return res
            return next((res for arg in get_args(tp) if (res := _find_in_type(arg)) is not None), None)

        if origin is Annotated:
            for meta in get_args(tp)[1:]:
                if isinstance(meta, _CachedResourceMarker):
                    return meta
            return _find_in_type(get_args(tp)[0])

        if origin in (Union, types.UnionType):
            return next((res for arg in get_args(tp) if (res := _find_in_type(arg)) is not None), None)

        return None

    return _find_in_type(field_info.annotation)
