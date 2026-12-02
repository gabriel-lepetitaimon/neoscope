from __future__ import annotations

import types
import uuid
import weakref
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any, TypeAliasType, Union, get_args, get_origin

import pydantic
from pydantic import GetCoreSchemaHandler
from pydantic_core import CoreSchema, core_schema

RSC_PREFIX = "rsc::"


@dataclass(frozen=True)
class ResourceEntry:
    key: str
    data: bytes


class ResourceManager:
    """Application-wide singleton managing heavy binary resources with identity deduplication,
    reference counting, and preload dispatch.
    """

    _instance: ResourceManager | None = None

    def __init__(self) -> None:
        self._store: dict[str, ResourceEntry] = {}
        self._ref_counts: dict[str, int] = {}
        # Maps id(obj) -> (weakref_to_obj, resource_key) for O(1) identity deduplication
        self._obj_index: dict[int, tuple[weakref.ref[Any], str]] = {}
        # Preload subscribers: list of (weakref_to_root_model, callback(key))
        self._preload_listeners: list[tuple[weakref.ref[Any], Callable[[str], None]]] = []

    @classmethod
    def get(cls) -> ResourceManager:
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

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
                break  # Only notify the first matching root model

    def _get_or_create[U](self, obj: U, serializer: Callable[[U], bytes]) -> tuple[ResourceHandle, bool]:
        """Internal helper returning `(handle, is_new)` with object identity (`is`) deduplication."""
        obj_id = id(obj)
        indexed = self._obj_index.get(obj_id)

        if indexed is not None:
            ref, existing_key = indexed
            if ref() is obj and existing_key in self._store:
                self._ref_counts[existing_key] = self._ref_counts.get(existing_key, 0) + 1
                return ResourceHandle(key=existing_key, manager=self), False

        key = f"{RSC_PREFIX}{uuid.uuid4().hex}"
        raw_bytes = serializer(obj)
        self._store[key] = ResourceEntry(key=key, data=raw_bytes)
        self._ref_counts[key] = 1

        def _on_obj_collected(_ref: weakref.ref[Any], oid: int = obj_id) -> None:
            self._obj_index.pop(oid, None)

        try:
            self._obj_index[obj_id] = (weakref.ref(obj, _on_obj_collected), key)
        except TypeError:
            pass

        return ResourceHandle(key=key, manager=self), True

    def register[U](self, obj: U, serializer: Callable[[U], bytes]) -> ResourceHandle:
        """Register an object in the cache, deduplicating by object identity (`is`)."""
        handle, _ = self._get_or_create(obj, serializer)
        return handle

    def preload[U](self, obj: U, owner: Any, serializer: Callable[[U], bytes]) -> ResourceHandle:
        """Register an object for preloading and notify bound widgets only if it is newly added."""
        handle, is_new = self._get_or_create(obj, serializer)
        if is_new and owner is not None:
            self._dispatch_preload(owner, handle.key)
        return handle

    def acquire(self, key: str) -> ResourceHandle | None:
        """Increment reference count for an existing key (e.g., during an async transfer)."""
        if key not in self._store:
            return None
        self._ref_counts[key] = self._ref_counts.get(key, 0) + 1
        return ResourceHandle(key=key, manager=self)

    def release(self, key: str) -> None:
        """Decrement reference count and evict the resource when no handles remain."""
        count = self._ref_counts.get(key, 0) - 1
        if count <= 0:
            self._ref_counts.pop(key, None)
            self._store.pop(key, None)
            stale_ids = [oid for oid, (_, k) in self._obj_index.items() if k == key]
            for oid in stale_ids:
                self._obj_index.pop(oid, None)
        else:
            self._ref_counts[key] = count

    def get_resource(self, key: str) -> ResourceEntry | None:
        return self._store.get(key)


class ResourceHandle:
    """RAII handle keeping a resource alive in ResourceManager as long as referenced."""

    def __init__(self, key: str, manager: ResourceManager) -> None:
        self.key = key
        self._manager = manager

    def __del__(self) -> None:
        self._manager.release(self.key)


class _CachedValue:
    """Internal wrapper binding a validated Python object to its ResourceHandle."""

    def __init__(self, value: Any, handle: ResourceHandle) -> None:
        self.value = value
        self.handle = handle

    @property
    def key(self) -> str:
        return self.handle.key


class _CachedResourceMarker:
    """Pydantic v2 metadata hook wrapping any type T into a ResourceManager-backed field."""

    def __init__(self) -> None:
        # Map source_type -> preload_fn to support shared instances via PEP 695 TypeAliasType
        self._preload_fns: dict[Any, Callable[[Any, Any], _CachedValue | None]] = {}

    def __get_pydantic_core_schema__(self, source_type: Any, handler: GetCoreSchemaHandler) -> CoreSchema:
        inner_schema = handler(source_type)
        inner_adapter: pydantic.TypeAdapter[Any] | None = None

        def _get_adapter() -> pydantic.TypeAdapter[Any]:
            nonlocal inner_adapter
            if inner_adapter is None:
                inner_adapter = pydantic.TypeAdapter(source_type)
            return inner_adapter

        def _to_bytes(typed_val: Any) -> bytes:
            adapter = _get_adapter()
            serialized = adapter.dump_python(typed_val)
            if isinstance(serialized, bytes):
                return serialized
            if isinstance(serialized, str):
                return serialized.encode("utf-8")
            return adapter.dump_json(typed_val)

        def _validate(val: Any, validator: core_schema.ValidatorFunctionWrapHandler) -> _CachedValue | None:
            if val is None:
                return None
            if isinstance(val, _CachedValue):
                return val
            typed_val = validator(val)
            handle = ResourceManager.get().register(typed_val, _to_bytes)
            return _CachedValue(typed_val, handle)

        def _preload(raw_val: Any, owner: Any) -> _CachedValue | None:
            if raw_val is None:
                return None
            if isinstance(raw_val, _CachedValue):
                return raw_val
            typed_val = _get_adapter().validate_python(raw_val)
            handle = ResourceManager.get().preload(typed_val, owner, _to_bytes)
            return _CachedValue(typed_val, handle)

        self._preload_fns[source_type] = _preload

        def _serialize(wrapper: _CachedValue | None, info: core_schema.SerializationInfo) -> Any:
            if wrapper is None:
                return None
            if info.context and info.context.get("inline_resources"):
                return _get_adapter().dump_python(wrapper.value, mode="json")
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
        preload_fn = self._preload_fns.get(source_type)
        if preload_fn is None:
            # Unwrap PEP 695 TypeAliasType on both the queried type and registered keys
            unwrapped_query = getattr(source_type, "__value__", source_type)
            preload_fn = next(
                (fn for tp, fn in self._preload_fns.items() if getattr(tp, "__value__", tp) == unwrapped_query),
                None,
            )
        if preload_fn is None:
            raise TypeError(f"No preload handler registered for type {source_type!r}")
        return preload_fn(raw_val, owner)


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
