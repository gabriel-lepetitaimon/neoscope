from __future__ import annotations

import uuid
import weakref
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any, TypeVar

import pydantic
from pydantic import GetCoreSchemaHandler
from pydantic_core import CoreSchema, SchemaSerializer, core_schema

RSC_PREFIX = "rsc::"
# T = TypeVar("T")


@dataclass(frozen=True)
class ResourceEntry:
    key: str
    data: bytes


class ResourceManager:
    """Application-wide singleton managing heavy binary resources with identity deduplication and ref-counting."""

    _instance: ResourceManager | None = None

    def __init__(self) -> None:
        self._store: dict[str, ResourceEntry] = {}
        self._ref_counts: dict[str, int] = {}
        # Maps id(obj) -> (weakref_to_obj, resource_key) for O(1) identity deduplication
        self._obj_index: dict[int, tuple[weakref.ref[Any], str]] = {}

    @classmethod
    def get(cls) -> ResourceManager:
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def register[T](self, obj: T, serializer: Callable[[T], bytes]) -> ResourceHandle:
        """Register an object in the cache, deduplicating by object identity (`is`)."""
        obj_id = id(obj)
        indexed = self._obj_index.get(obj_id)

        if indexed is not None:
            ref, existing_key = indexed
            if ref() is obj and existing_key in self._store:
                self._ref_counts[existing_key] = self._ref_counts.get(existing_key, 0) + 1
                return ResourceHandle(key=existing_key, manager=self)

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

        return ResourceHandle(key=key, manager=self)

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

    def __get_pydantic_core_schema__(self, source_type: Any, handler: GetCoreSchemaHandler) -> CoreSchema:
        inner_schema = handler(source_type)
        inner_adapter: pydantic.TypeAdapter[Any] | None = None

        def _to_bytes(typed_val: Any) -> bytes:
            nonlocal inner_adapter
            if inner_adapter is None:
                # Built lazily after model construction so all TypeAliasType definitions are resolved
                inner_adapter = pydantic.TypeAdapter(source_type)

            serialized = inner_adapter.dump_python(typed_val)
            if isinstance(serialized, bytes):
                return serialized
            if isinstance(serialized, str):
                return serialized.encode("utf-8")
            return inner_adapter.dump_json(typed_val)

        def _validate(val: Any, validator: core_schema.ValidatorFunctionWrapHandler) -> _CachedValue | None:
            if val is None:
                return None
            if isinstance(val, _CachedValue):
                return val
            typed_val = validator(val)
            handle = ResourceManager.get().register(typed_val, _to_bytes)
            return _CachedValue(typed_val, handle)

        def _serialize(wrapper: _CachedValue | None) -> str | None:
            if wrapper is None:
                return None
            return wrapper.key

        return core_schema.no_info_wrap_validator_function(
            _validate,
            inner_schema,
            serialization=core_schema.plain_serializer_function_ser_schema(
                _serialize,
                return_schema=core_schema.nullable_schema(core_schema.str_schema()),
                when_used="json",
            ),
        )


# Native PEP 695 generic type alias:
# - Pylance / mypy / Pyright treat `CachedResource[T]` strictly as `T` (full autocomplete on `self.image.shape`)
# - Pydantic v2 inspects `_CachedResourceMarker` at schema generation time
type CachedResource[T] = Annotated[T, _CachedResourceMarker()]
