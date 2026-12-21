from __future__ import annotations

import copy
import functools
import inspect
import os
import types
import weakref
from collections.abc import Callable, Generator, Mapping, Sequence
from contextlib import contextmanager
from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    ClassVar,
    Concatenate,
    Literal,
    NamedTuple,
    Self,
    Union,
    get_args,
    get_origin,
    get_type_hints,
)

import pydantic
import pydantic_core
from pydantic import PrivateAttr

from .resources import RSC_PREFIX, ResourceHandle, _CachedValue, to_cached_annotation

_DELETED = {"__deleted__": True}

_COMMAND_ATTR = "__neoscope_command__"
_EVENT_CALLBACK_ATTR = "_callback_on_event"


if TYPE_CHECKING:
    from .base_widget_model import BaseWidgetModel


def is_deleted(value: Any) -> bool:
    return value is _DELETED or (isinstance(value, dict) and value.get("__deleted__") is True)


class EventSubscription:
    """Handle returned when subscribing to an event, allowing to unsubscribe."""

    def __init__(self, unsubscribe_fn: Callable[[], None]):
        self._unsubscribe_fn = unsubscribe_fn
        self._active = True

    def unsubscribe(self) -> None:
        if self._active:
            self._unsubscribe_fn()
            self._active = False

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *args: object) -> None:
        self.unsubscribe()


type ArgsDeserializer = Callable[[Sequence[Any], dict[str, Any]], tuple[tuple[Any, ...], dict[str, Any]]]


class EventListener(NamedTuple):
    """Callable wrapper pairing an event callback with an optional argument deserializer."""

    callback: Callable[..., Any]
    args_deserializer: ArgsDeserializer | None = None

    @staticmethod
    def from_signature(func: Callable[..., Any], *, skip_self: bool = True) -> ArgsDeserializer:
        """Build a lazy Pydantic-based argument deserializer from `func`'s type annotations."""
        sig = inspect.signature(func)
        param_names = list(sig.parameters.keys())[1:] if skip_self else list(sig.parameters.keys())
        adapters: dict[str, pydantic.TypeAdapter[Any]] | None = None

        def _get_adapters() -> dict[str, pydantic.TypeAdapter[Any]]:
            nonlocal adapters
            if adapters is None:
                module = inspect.getmodule(func)
                globalns = vars(module) if module is not None else None
                hints = get_type_hints(func, globalns=globalns)
                adapters = {name: pydantic.TypeAdapter(hints[name]) for name in param_names if name in hints}
            return adapters

        def _deserialize(args: Sequence[Any], kwargs: dict[str, Any]) -> tuple[tuple[Any, ...], dict[str, Any]]:
            param_adapters = _get_adapters()
            if not param_adapters:
                return tuple(args), kwargs

            bound = sig.bind_partial(None, *args, **kwargs) if skip_self else sig.bind_partial(*args, **kwargs)
            for name, adapter in param_adapters.items():
                if name in bound.arguments:
                    bound.arguments[name] = adapter.validate_python(bound.arguments[name])

            out_args = bound.args[1:] if skip_self else bound.args
            return out_args, bound.kwargs

        return _deserialize

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        if self.args_deserializer is not None:
            args, kwargs = self.args_deserializer(args, kwargs)
        return self.callback(*args, **kwargs)


class BoundEventSubscriber[**P]:
    """Object bound to a model instance, allowing to subscribe to an event with a callback."""

    def __init__(self, model: BaseModel, descriptor: EventSubscribeDescriptor[P]):
        self._model = model
        self._descriptor = descriptor
        self.__doc__ = descriptor.__doc__

    def __call__(self, callback: Callable[P, Any]) -> EventSubscription:
        listener = EventListener(callback, args_deserializer=self._descriptor.args_deserializer)
        return self._model._add_event_listener(self._descriptor.event_name, listener)


class EventSubscribeDescriptor[**P]:
    """Descriptor exposing the subscription method with its signature and docstring."""

    def __init__(
        self,
        event_name: str,
        func: Callable[..., Any],
        *,
        args_deserializer: ArgsDeserializer | None = None,
    ):
        self.event_name = event_name
        self.func = func
        self.args_deserializer = (
            args_deserializer if args_deserializer is not None else EventListener.from_signature(func, skip_self=True)
        )
        functools.update_wrapper(self, func)  # type: ignore

    def __get__(self, instance: BaseModel | None, owner: type[BaseModel]) -> Any:
        if instance is None:
            return self
        return BoundEventSubscriber[P](instance, self)


def event(
    name: str,
    *,
    args_deserializer: ArgsDeserializer | None = None,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Decorator for marking an internal method as the default handler for an event."""

    def decorator(func: Callable[..., Any]) -> Callable[..., Any]:
        deserializer = (
            args_deserializer if args_deserializer is not None else EventListener.from_signature(func, skip_self=True)
        )
        setattr(func, _EVENT_CALLBACK_ATTR, (name, deserializer))
        return func

    return decorator


def event_subscribe[**P](
    name: str,
    *,
    args_deserializer: ArgsDeserializer | None = None,
) -> Callable[[Callable[P, Any]], EventSubscribeDescriptor[P]]:
    """Decorator for exposing a typed and documented subscription method on a BaseModel."""

    def decorator(func: Callable[P, Any]) -> EventSubscribeDescriptor[P]:
        return EventSubscribeDescriptor[P](name, func, args_deserializer=args_deserializer)

    return decorator


def command[S: BaseModel, **P, R](
    name: str | None = None,
) -> Callable[[Callable[Concatenate[S, P], R]], Callable[Concatenate[S, P], R]]:
    """Decorator marking a BaseModel method as an imperative command forwarded to the frontend."""

    def decorator(func: Callable[Concatenate[S, P], R]) -> Callable[Concatenate[S, P], R]:
        cmd_name = name or func.__name__
        sig = inspect.signature(func)
        adapters: dict[str, pydantic.TypeAdapter[Any]] | None = None

        def _get_adapters() -> dict[str, pydantic.TypeAdapter[Any]]:
            nonlocal adapters
            if adapters is None:
                # Resolve forward refs using the function's module globals
                module = inspect.getmodule(func)
                globalns = vars(module) if module is not None else None
                hints = get_type_hints(func, globalns=globalns)
                adapters = {
                    param_name: pydantic.TypeAdapter(hints[param_name])
                    for param_name in list(sig.parameters.keys())[1:]
                    if param_name in hints
                }
            return adapters

        @functools.wraps(func)
        def wrapper(self: S, *args: P.args, **kwargs: P.kwargs) -> R:
            result = func(self, *args, **kwargs)

            bound = sig.bind(self, *args, **kwargs)
            bound.apply_defaults()
            param_adapters = _get_adapters()

            serialized_args: list[Any] = []
            for param_name, val in list(bound.arguments.items())[1:]:
                if param_name in param_adapters:
                    adapter = param_adapters[param_name]
                    validated = adapter.validate_python(val)
                    serialized_args.append(adapter.dump_python(validated, mode="json"))
                elif val is not None and hasattr(type(val), "__get_pydantic_core_schema__"):
                    serialized_args.append(pydantic.TypeAdapter(type(val)).dump_python(val, mode="json"))
                elif isinstance(val, pydantic.BaseModel):
                    serialized_args.append(val.model_dump(mode="json"))
                else:
                    serialized_args.append(val)

            self._notify_command(cmd_name, serialized_args)
            return result

        setattr(wrapper, _COMMAND_ATTR, cmd_name)
        return wrapper

    return decorator


_DEPENDENCIES_ATTR = "__dependencies__"
_MISSING = object()


def _matches_dependency(changed_path: str, dep: str) -> bool:
    return changed_path == dep or dep.startswith(f"{changed_path}.") or changed_path.startswith(f"{dep}.")


def computed_field(
    *deps: str,
) -> Callable[[Callable[..., Any] | property | functools.cached_property[Any]], Any]:
    """Decorator declaring a reactive Pydantic `computed_field` dependent on `deps`.

    Supports plain methods, `@property`, and `@functools.cached_property`.
    When any field in `deps` changes, the dependent computed field is re-evaluated
    and emits `_notify_change` only if its value actually changed.
    """

    def decorator(func: Callable[..., Any] | property | functools.cached_property[Any]) -> Any:
        if isinstance(func, functools.cached_property):
            target = func.func
            prop: property | functools.cached_property[Any] = func
        elif isinstance(func, property):
            target = func.fget
            prop = func
        else:
            target = func
            prop = property(func)

        if target is not None:
            setattr(target, _DEPENDENCIES_ATTR, frozenset(deps))
        return pydantic.computed_field(prop)

    return decorator


ChangeSource = Literal["python", "frontend", "memoized"]


class ChangeWatcherOptions(NamedTuple):
    recursive: bool = True
    pass_source: bool = False


class BaseModel(pydantic.BaseModel):
    """A base model that tracks its parent path, propagates field changes/commands upward, and handles events."""

    model_config = pydantic.ConfigDict(validate_assignment=True, ignored_types=(EventSubscribeDescriptor,))

    _parameters: ClassVar[Sequence[str]] = ()
    _model_parameters: ClassVar[tuple[str, ...]] = ()

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        events_callback: dict[str, EventListener] = {}
        param_names: dict[str, None] = {}

        # --- Scan for @event decorators and _parameters across MRO  ---
        for base in reversed(cls.__mro__):
            for attr_value in base.__dict__.values():
                if callable(attr_value) and hasattr(attr_value, _EVENT_CALLBACK_ATTR):
                    ev_name, deserializer = getattr(attr_value, _EVENT_CALLBACK_ATTR)
                    events_callback[ev_name] = EventListener(attr_value, args_deserializer=deserializer)

            for name in base.__dict__.get("_parameters", ()):
                param_names[name] = None

        cls._events_callback = events_callback
        cls._model_parameters = tuple(param_names)

    @classmethod
    def __pydantic_init_subclass__(cls, **kwargs: Any) -> None:
        super().__pydantic_init_subclass__(**kwargs)

        # --- Validate declared _parameters against actual model fields ---
        all_fields = cls.model_all_fields()
        unknown_params = [name for name in cls._model_parameters if name not in all_fields]
        if unknown_params:
            raise AttributeError(
                f"{cls.__name__}._parameters references unknown field(s): {unknown_params}. "
                f"Available fields: {list(all_fields)}"
            )

        # --- Scan for @computed_field dependencies (model_computed_fields is now populated) ---
        dependent_fields: dict[str, list[str]] = {}
        for comp_name, comp_info in cls.model_computed_fields.items():
            wrapped = comp_info.wrapped_property
            target = wrapped.func if isinstance(wrapped, functools.cached_property) else getattr(wrapped, "fget", None)
            deps: frozenset[str] = getattr(target, _DEPENDENCIES_ATTR, frozenset())
            for dep in deps:
                dependent_fields.setdefault(dep, []).append(comp_name)

        cls._dependent_fields = dependent_fields

    _parent_ref: weakref.ref[BaseModel] | None = PrivateAttr(default=None)
    _name: str = PrivateAttr(default="")
    _preloaded_handles: dict[str, list[ResourceHandle]] = PrivateAttr(default_factory=dict)
    _event_listeners: dict[str, list[EventListener]] = PrivateAttr(default_factory=dict)
    _change_watchers: list[tuple[ChangeWatcherOptions, Callable[..., None]]] = PrivateAttr(default_factory=list)

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._init_private_state()
        self._rebind_self(recursive=False)  # Bind all children to this model

    __hash__ = object.__hash__  # type: ignore

    def _init_private_state(self) -> None:
        """Initialize private runtime attributes bypassed by `model_construct()`."""
        self._parent_ref = None
        self._name = ""
        self._preloaded_handles = {}
        self._event_listeners = {}
        self._change_watchers = []

    @classmethod
    def reconstruct_from(cls, old_instance: Any) -> Self:
        """Rebuild an instance of `cls` from an existing object (e.g. after module hot-reload)
        without re-validating heavy fields, while initializing all internal reactive state.
        """
        raw_dict = object.__getattribute__(old_instance, "__dict__")
        data = {field: raw_dict[field] for field in type(old_instance).model_fields if field in raw_dict}
        rebuilt = cls.model_construct(**data)
        rebuilt._init_private_state()
        rebuilt._rebind_self(recursive=True)
        return rebuilt

    def _set_parent(self, parent: BaseModel, name: str) -> None:
        self._parent_ref = weakref.ref(parent)
        self._name = name

    def parent(self) -> BaseModel | None:
        """Return the immediate parent model, or None if this is the root."""
        return self._parent_ref() if self._parent_ref is not None else None

    def root_parent(self) -> BaseModel:
        """Recursively resolve and return the top-level root model."""
        parent = self._parent_ref() if self._parent_ref is not None else None
        return parent.root_parent() if parent is not None else self

    def _get_full_path(self, field_name: str | None = None) -> str:
        self_path = self._name
        if self._parent_ref is not None and (parent := self._parent_ref()) is not None:
            p_path = parent._get_full_path()
            if p_path:
                self_path = f"{p_path}.{self._name}"
        if field_name:
            self_path = f"{self_path}.{field_name}" if self_path else field_name
        return self_path

    def _path_relative_to(self, ancestor: BaseModel, leaf: str | None = None) -> str:
        rel_parts: list[str] = []
        curr: BaseModel | None = self
        while curr is not None and curr is not ancestor:
            if curr._name:
                rel_parts.append(curr._name)
            curr = curr.parent()
        if leaf:
            rel_parts.insert(0, leaf)
        return ".".join(reversed(rel_parts))

    def _nearest_widget_parent(self) -> BaseWidgetModel | None:
        from .base_widget_model import BaseWidgetModel

        curr: BaseModel | None = self
        while curr is not None:
            if isinstance(curr, BaseWidgetModel):
                return curr
            curr = curr.parent()
        return None

    def disable_frontend_sync(self, fields: str | Sequence[str] | None = None) -> Self:
        """Disable Frontend -> Python synchronization for all (`fields=None`) or specified fields on this model."""
        widget = self._nearest_widget_parent()
        if widget is None:
            raise RuntimeError("disable_sync() requires the model to be attached to a BaseWidgetModel.")

        # Compute path relative to `widget` ("" if `self is widget`)
        rel_prefix = self._path_relative_to(widget)
        targets = [""] if fields is None else ([fields] if isinstance(fields, str) else list(fields))
        new_paths = [f"{rel_prefix}.{t}" if rel_prefix and t else (rel_prefix or t) for t in targets]

        updated = list(dict.fromkeys([*widget.disabled_frontend_sync, *new_paths]))
        if updated != widget.disabled_frontend_sync:
            widget.disabled_frontend_sync = updated  # Triggers normal upward _notify_change -> synced to TS!
        return self

    @classmethod
    def _is_subclass(cls, tp: Any) -> bool:
        origin = get_origin(tp)
        if origin is Annotated:
            return cls._is_subclass(get_args(tp)[0])
        if origin in (Union, types.UnionType):
            return any(cls._is_subclass(arg) for arg in get_args(tp))
        return isinstance(tp, type) and issubclass(tp, BaseModel)

    @classmethod
    @functools.cache
    def _get_watched_dict_adapter(cls, field_name: str) -> pydantic.TypeAdapter[Any] | None:
        field_info = cls.model_fields.get(field_name)
        if field_info is None or field_info.annotation is None:
            return None

        value_type = _extract_model_dict_value_type(field_info.annotation)
        if value_type is None:
            return None

        return pydantic.TypeAdapter(value_type)

    @classmethod
    def _is_model_dict_field(cls, field_name: str) -> bool:
        return cls._get_watched_dict_adapter(field_name) is not None

    def _bind_child(self, field_name: str, value: Any, *, recursive: bool = True) -> None:
        """Attach parent reference and path name to nested BaseModels or dicts of BaseModels."""
        if isinstance(value, BaseModel):
            value._set_parent(self, field_name)
            if recursive:
                for child_field in type(value).model_fields:
                    value._bind_child(child_field, getattr(value, child_field), recursive=True)
        elif isinstance(value, dict) and not isinstance(value, _WatchedDict):
            adapter = type(self)._get_watched_dict_adapter(field_name)
            if adapter is not None:
                watched = _WatchedDict(
                    value,
                    parent_model=self,
                    field_name=field_name,
                    value_adapter=adapter,
                )
                self.__dict__[field_name] = watched  # type: ignore

    def _rebind_self(self, recursive: bool = True) -> None:
        """Forget parent reference and rebind all children to this model, useful after a copy."""
        self._parent_ref = None
        self._name = ""
        self._preloaded_handles = {}
        self._event_listeners = {}
        for field_name in type(self).model_fields:
            self._bind_child(field_name, getattr(self, field_name), recursive=recursive)

    def __copy__(self) -> Self:
        """Shallow copy the model, cloning the complete arborescence of nested BaseModels and _WatchedDicts, but keeping the underlying resources."""
        clone = super().__copy__()
        for field_name in type(clone).model_fields:
            val = getattr(clone, field_name)
            if isinstance(val, BaseModel):
                clone.__dict__[field_name] = copy.copy(val)  # type: ignore
            elif isinstance(val, _WatchedDict):
                clone.__dict__[field_name] = {  # type: ignore
                    k: copy.copy(v) if isinstance(v, BaseModel) else v for k, v in val.items()
                }
        clone._rebind_self(recursive=False)
        return clone

    def __deepcopy__(self, memo: dict[int, Any] | None = None) -> Self:
        clone = super().__deepcopy__(memo)
        clone._rebind_self(recursive=True)
        return clone

    ### FIELD ACCESS ###
    @classmethod
    def model_all_fields(cls) -> dict[str, pydantic.fields.FieldInfo | pydantic.fields.ComputedFieldInfo]:
        return {**cls.model_fields, **cls.model_computed_fields}

    def __getattribute__(self, name: str) -> Any:
        val = super().__getattribute__(name)
        if isinstance(val, _CachedValue):
            return val.value
        return val

    def _resolve_container(self, path: str | Sequence[str]) -> tuple[Any, BaseModel, str]:
        """Traverse `path` and return `(target_object, nearest_owning_BaseModel, field_name_on_owner)`."""
        parts = path.split(".") if isinstance(path, str) else list(path)
        if not parts:
            raise ValueError("Field path cannot be empty.")

        curr: Any = self
        owner_model: BaseModel = self
        owner_field: str = parts[0]

        for idx, part in enumerate(parts):
            if isinstance(curr, BaseModel):
                owner_model = curr
                owner_field = part
                curr = getattr(curr, part)
            elif isinstance(curr, dict):
                curr = curr[part]
                if isinstance(curr, BaseModel) and idx + 1 < len(parts):
                    owner_model = curr
                    owner_field = parts[idx + 1]
            else:
                raise TypeError(f"Cannot traverse '{part}' on {type(curr).__name__} in path '{'.'.join(parts)}'.")

        return curr, owner_model, owner_field

    def get_field(self, path: str | Sequence[str]) -> Any:
        """Return the value at `path` (supports dotted paths like `'layers.l1.opacity'`)."""
        target, _, _ = self._resolve_container(path)
        return target

    ### FIELD ASSIGNMENT & VALIDATION ###
    def set_field(self, name: str | Sequence[str], value: Any, *, source: ChangeSource = "python") -> None:
        """Assign a model field (or dotted path like `'layers.l1.opacity'`) and emit notifications tagged with `source`."""
        parts = name.split(".") if isinstance(name, str) else list(name)
        if not parts:
            raise ValueError("Field path cannot be empty.")

        # 1. `name` is a nested field
        if len(parts) > 1:
            parent, owner_model, owner_field = self._resolve_container(parts[:-1])
            field = parts[-1]

            if isinstance(parent, BaseModel):
                parent.set_field(field, value, source=source)
            elif isinstance(parent, dict):
                if is_deleted(value):
                    if field in parent:
                        if isinstance(parent, _WatchedDict):
                            parent.delete(field, source=source)
                        else:
                            del parent[field]
                            owner_model.notify_field_changed(owner_field, source=source)
                else:
                    if isinstance(parent, _WatchedDict):
                        parent.set(field, value, source=source)
                    else:
                        parent[field] = value
                        owner_model.notify_field_changed(owner_field, source=source)
            else:
                raise TypeError(f"Cannot set field '{field}' on {type(parent).__name__}.")
            return

        # 2. `name` is a direct field of this model
        field = parts[0]
        if field in type(self).model_fields:
            # Ignore frontend overwrites of CachedResource fields
            if source == "frontend":
                raw_current = self.__dict__.get(field)
                if isinstance(raw_current, _CachedValue) or (isinstance(value, str) and value.startswith(RSC_PREFIX)):
                    return

            old_value = getattr(self, field, None)
            try:
                super().__setattr__(field, value)
            except pydantic.ValidationError as exc:
                raise _format_validation_error(exc, self._get_full_path(field)) from exc

            new_value = getattr(self, field)

            # If the field was a CachedResource, remove any preloaded handles associated with the previous value
            if isinstance(self.__dict__.get(field), _CachedValue):
                assigned_key = self.__dict__[field].key
                handles = self._preloaded_handles.get(field)
                if handles:
                    self._preloaded_handles[field] = [h for h in handles if h.key != assigned_key]

            # Ensure the new value is bound to this model and notify watchers if it changed
            self._bind_child(field, new_value, recursive=True)
            if old_value is not new_value:
                self._notify_change(field, new_value, source=source)
            return

        else:  # 3. Fallback for regular/private attributes
            super().__setattr__(field, value)

    def __setattr__(self, name: str, value: Any) -> None:
        self.set_field(name, value, source="python")

    @contextmanager
    def mutate(self, field_name: str) -> Generator[Any]:
        """Context manager allowing to mutate an atomic field in place and notify on exit."""
        yield getattr(self, field_name)
        self.notify_field_changed(field_name)

    ### CHANGES & COMMAND PROPAGATION ###
    def on_change(
        self,
        callback: Callable[[str, Any], None] | Callable[[str, Any, ChangeSource], None],
        *,
        recursive: bool = True,
    ) -> EventSubscription:
        """Subscribe to field mutations on this model (and optionally its nested submodels).

        `callback` may accept either `(field_path, value)` or `(field_path, value, source)`
        where `source` is `"python"` or `"frontend"`.
        """
        sig = inspect.signature(callback)
        positional = [
            p
            for p in sig.parameters.values()
            if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        ]
        has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in sig.parameters.values())
        pass_source = has_varargs or len(positional) >= 3

        entry = (ChangeWatcherOptions(recursive=recursive, pass_source=pass_source), callback)
        self._change_watchers.append(entry)

        def _remove() -> None:
            if entry in self._change_watchers:
                self._change_watchers.remove(entry)

        return EventSubscription(_remove)

    def notify_field_changed(self, field_name: str, source: ChangeSource = "python") -> None:
        """Force sending a notification for an atomic field modified in place."""
        if field_name in type(self).model_all_fields():
            self._notify_change(field_name, getattr(self, field_name), source=source)

    def _notify_change(self, field: str, value: Any, *, source: ChangeSource = "python") -> None:
        """Propagate a field mutation to local watchers and upward to parent models."""
        is_child_change = "." in field

        for options, watcher in list(self._change_watchers):
            if is_child_change and not options.recursive:
                continue
            if options.pass_source:
                watcher(field, value, source)
            else:
                watcher(field, value)

        if self._parent_ref is not None and (parent := self._parent_ref()) is not None:
            full_path = f"{self._name}.{field}" if self._name else field
            parent._notify_change(full_path, value, source=source)

        self._update_dependent_fields(field, source=source)

    def _update_dependent_fields(self, changed_path: str, source: ChangeSource) -> None:
        """Invalidate and notify computed fields depending on `changed_path`."""
        dependent_fields = type(self)._dependent_fields
        if not dependent_fields:
            return

        field_to_update: dict[str, None] = {}  # Dict to preserve addition order and avoid duplicates
        for dep, fields in dependent_fields.items():
            if _matches_dependency(changed_path, dep):
                field_to_update |= {f: None for f in fields}

        for field in field_to_update:
            old_value = self.__dict__.pop(field, _MISSING)  # type: ignore
            new_value = getattr(self, field)
            if old_value is _MISSING or old_value != new_value:
                self._notify_change(field, new_value, source=source)

    def _notify_command(self, cmd_name: str, args: list[Any]) -> None:
        """Propagate an imperative command call upward to the root BaseWidgetModel."""
        if self._parent_ref is not None and (parent := self._parent_ref()) is not None:
            full_path = f"{self._name}.{cmd_name}" if self._name else cmd_name
            parent._notify_command(full_path, args)

    ### PARAMETERS ###
    @classmethod
    def model_parameters(cls) -> tuple[str, ...]:
        """Return the ordered tuple of parameter field names declared on `cls` and its base classes."""
        return cls._model_parameters

    def _list_children_parameters(
        self, prefix: str = "", sep: str = ".", recursive: bool = True
    ) -> Generator[str, None, None]:
        """Recursively yield parameter field paths for this instance, descending into submodels and watched dicts."""
        for field_name in self.model_all_fields():
            key = f"{prefix}{sep}{field_name}" if prefix else field_name
            val = getattr(self, field_name)
            if recursive and isinstance(val, BaseModel):
                yield from val._list_children_parameters(prefix=key, sep=sep, recursive=True)
            elif recursive and isinstance(val, dict) and type(self)._is_model_dict_field(field_name):
                for dict_key, dict_item in val.items():
                    item_prefix = f"{key}{sep}{dict_key}"
                    if isinstance(dict_item, BaseModel):
                        yield from dict_item._list_children_parameters(prefix=item_prefix, sep=sep, recursive=True)
                    else:
                        yield item_prefix
            elif field_name in type(self)._model_parameters:
                yield key

    def parameters(self, recursive: bool = True) -> tuple[str, ...]:
        """Return parameter field paths for this instance, descending into submodels and watched dicts when `recursive=True`."""
        out: tuple[str, ...] = type(self)._model_parameters
        if recursive:
            out += tuple(self._list_children_parameters(recursive=True))
        return out

    def _dump_parameters_dict(self) -> dict[str, Any]:
        """Serialize all parameter paths (`self.parameters(recursive=True)`) into a flat JSON dict."""
        result: dict[str, Any] = {}
        for param_path in self.parameters(recursive=True):
            result[param_path] = self.serialize_field(param_path)
        return result

    def _apply_parameters_dict(self, data: Mapping[str, Any]) -> None:
        """Apply a flat dict of parameter values onto `self` (ignoring unknown/removed parameters)."""
        valid_params = set(self.parameters(recursive=True))
        for param_path, value in data.items():
            if param_path in valid_params:
                self.set_field(param_path, value, source="memoized")

    def memoize_parameters(
        self,
        cfg_file: str | os.PathLike[str],
        *,
        frontend_only: bool = True,
        debounce_s: float = 0.2,
    ) -> Self:
        import json
        import os
        import threading
        from pathlib import Path

        path = Path(cfg_file)
        if path.exists():
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, Mapping):
                self._apply_parameters_dict(loaded)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(self._dump_parameters_dict(), indent=2), encoding="utf-8")

        weak_self = weakref.ref(self)
        write_lock = threading.Lock()
        pending_timer: threading.Timer | None = None

        def _flush_to_disk() -> None:
            model_obj = weak_self()
            if model_obj is None:
                return
            payload = json.dumps(model_obj._dump_parameters_dict(), indent=2)
            with write_lock:
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp_path = path.with_suffix(f"{path.suffix}.tmp")
                tmp_path.write_text(payload, encoding="utf-8")
                os.replace(tmp_path, path)

        def _on_local_change(local_path: str, _value: Any, source: ChangeSource) -> None:
            nonlocal pending_timer
            model_obj = weak_self()
            if model_obj is None:
                return
            if frontend_only and source != "frontend":
                return

            params = model_obj.parameters(recursive=True)
            if not any(
                local_path == p or local_path.startswith(f"{p}.") or p.startswith(f"{local_path}.") for p in params
            ):
                return

            with write_lock:
                if pending_timer is not None:
                    pending_timer.cancel()
                if debounce_s <= 0:
                    _flush_to_disk()
                else:
                    pending_timer = threading.Timer(debounce_s, _flush_to_disk)
                    pending_timer.daemon = True
                    pending_timer.start()

        self.on_change(_on_local_change, recursive=True)
        return self

    ### EVENT HANDLING (LOCAL & ROUTED) ###
    def _add_event_listener(
        self,
        event_name: str,
        listener: EventListener | Callable[..., Any],
    ) -> EventSubscription:
        entry = listener if isinstance(listener, EventListener) else EventListener(listener)
        listeners = self._event_listeners.setdefault(event_name, [])
        listeners.append(entry)

        def _remove() -> None:
            if entry in listeners:
                listeners.remove(entry)

        return EventSubscription(_remove)

    def _clear_event_handlers(self) -> None:
        """Clear all user event callbacks on this model and nested submodels."""
        self._event_listeners.clear()

        for field_name in type(self).model_fields:
            val = getattr(self, field_name, None)
            if isinstance(val, BaseModel):
                val._clear_event_handlers()
            elif isinstance(val, dict):
                for item in val.values():
                    if isinstance(item, BaseModel):
                        item._clear_event_handlers()
            elif isinstance(val, list):
                for item in val:
                    if isinstance(item, BaseModel):
                        item._clear_event_handlers()

    def _dispatch_event(self, event_path: str, args: Sequence[Any] = (), kwargs: dict[str, Any] | None = None) -> None:
        """Route a dotted event path (e.g. 'camera.pan' or 'layers.l1.select') to the target submodel."""
        kwargs = kwargs or {}
        if "." in event_path:
            head, tail = event_path.split(".", 1)
            child = self[head] if isinstance(self, dict) else getattr(self, head, None)
            if isinstance(child, BaseModel):
                child._dispatch_event(tail, args=args, kwargs=kwargs)
            elif isinstance(child, dict) and "." in tail:
                dict_key, sub_event = tail.split(".", 1)
                item = child.get(dict_key)
                if isinstance(item, BaseModel):
                    item._dispatch_event(sub_event, args=args, kwargs=kwargs)
            return

        internal_cb = type(self)._events_callback.get(event_path)
        if internal_cb is not None:
            internal_cb(self, *args, **kwargs)

        for listener in list(self._event_listeners.get(event_path, [])):
            listener(*args, **kwargs)

    ### RESOURCE PRELOADING & SERIALIZATION ###
    def preload(self, field_name: str, obj: Any) -> _CachedValue | None:
        """Preload a resource object (or lazy factory) for a field annotated with `CachedResource`
        and return a `_CachedValue` wrapper directly assignable to `CachedResource` fields.
        """
        if obj is None:
            return None

        field_info = type(self).model_fields.get(field_name)
        if field_info is None:
            raise AttributeError(f"'{type(self).__name__}' has no field '{field_name}'")

        cached_ann = to_cached_annotation(field_info)
        if cached_ann is None:
            raise TypeError(f"Field '{field_name}' is not annotated with CachedResource")

        # Extract the inner type argument T from CachedResource[T]
        args = get_args(field_info.annotation)
        source_type = args[0] if args else field_info.annotation

        cached_val: _CachedValue | None = cached_ann.preload_for_type(source_type, obj, owner=self)
        if cached_val is None:
            return None

        self._preloaded_handles.setdefault(field_name, []).append(cached_val.handle)
        return cached_val

    def serialize_field(self, field_path: str | Sequence[str], *, context: dict[str, Any] | None = None) -> Any:
        if isinstance(field_path, str):
            field_path = field_path.split(".")
        include: Any = functools.reduce(lambda acc, f: {f: acc}, reversed(field_path), True)

        curr = self.model_dump(mode="json", include=include, context=context)
        for f in field_path:
            curr = curr[f]

        return curr

    def dump_flat_json(self, *, sep: str = ".", prefix: str = "") -> dict[str, Any]:
        flat: dict[str, Any] = {}
        serialized = self.model_dump(mode="json")

        for field_name in self.model_all_fields():
            key = f"{prefix}{sep}{field_name}" if prefix else field_name
            val = getattr(self, field_name)
            ser_val = serialized.get(field_name)

            if isinstance(val, BaseModel):
                flat.update(val.dump_flat_json(sep=sep, prefix=key))
            elif isinstance(val, dict) and type(self)._is_model_dict_field(field_name):
                assert ser_val is not None, f"Serialized value for field {field_name} is None"
                for dict_key, dict_item in val.items():
                    item_prefix = f"{key}{sep}{dict_key}"
                    if isinstance(dict_item, BaseModel):
                        flat.update(dict_item.dump_flat_json(sep=sep, prefix=item_prefix))
                    else:
                        flat[item_prefix] = ser_val.get(dict_key)
            else:
                flat[key] = ser_val

        return flat


def _extract_model_dict_value_type(annotation: Any) -> Any | None:
    origin = get_origin(annotation)
    if origin is Annotated:
        return _extract_model_dict_value_type(get_args(annotation)[0])
    if origin in (Union, types.UnionType):
        for arg in get_args(annotation):
            res = _extract_model_dict_value_type(arg)
            if res is not None:
                return res
        return None
    if origin is dict:
        args = get_args(annotation)
        if len(args) == 2 and BaseModel._is_subclass(args[1]):
            return args[1]
    return None


def _extract_submodels(annotation: Any) -> list[type[BaseModel]]:
    """Extract all BaseModel subclasses referenced directly or inside Annotated / Union / dict[K, V]."""
    origin = get_origin(annotation)
    if origin is Annotated:
        return _extract_submodels(get_args(annotation)[0])
    if origin in (Union, types.UnionType):
        models: list[type[BaseModel]] = []
        for arg in get_args(annotation):
            models.extend(_extract_submodels(arg))
        return models
    if origin is dict:
        args = get_args(annotation)
        return _extract_submodels(args[1]) if len(args) == 2 else []
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return [annotation]
    return []


def _format_validation_error(exc: pydantic.ValidationError, full_path: str) -> pydantic.ValidationError:
    """Re-create a ValidationError prefixing each error with the full path in the neoscope tree."""
    line_errors: list[pydantic_core.InitErrorDetails] = []
    prefix = f"[{full_path}] " if full_path else ""
    for err in exc.errors():
        loc = (full_path, *err["loc"]) if full_path else err["loc"]
        line_errors.append(
            {
                "type": pydantic_core.PydanticCustomError(
                    err["type"],  # pyright: ignore[reportArgumentType]
                    "{prefix}{message}",
                    {"prefix": prefix, "message": err["msg"]},
                ),
                "loc": loc,
                "input": err["input"],
            }
        )
    return pydantic.ValidationError.from_exception_data(title=exc.title, line_errors=line_errors)


class _WatchedDict(dict):
    """Observable dictionary assigning full dotted paths (`field_name.key`) to child BaseModels."""

    def __init__(
        self,
        initial: dict[str, Any],
        parent_model: BaseModel,
        field_name: str,
        value_adapter: pydantic.TypeAdapter[Any] | None = None,
    ):
        super().__init__()
        self._parent_ref = weakref.ref(parent_model)
        self._field_name = field_name
        self._value_adapter = value_adapter
        for k, v in initial.items():
            super().__setitem__(k, self._validate_and_bind(k, v))

    def _validate_and_bind(self, key: str, value: Any) -> Any:
        if self._value_adapter is not None:
            try:
                value = self._value_adapter.validate_python(value)
            except pydantic.ValidationError as exc:
                parent = self._parent_ref()
                if parent is not None:
                    full_path = f"{parent._get_full_path(self._field_name)}.{key}"
                else:
                    full_path = f"{self._field_name}.{key}"
                raise _format_validation_error(exc, full_path) from exc
        if isinstance(value, BaseModel) and (parent := self._parent_ref()) is not None:
            parent._bind_child(f"{self._field_name}.{key}", value, recursive=True)
        return value

    def _notify_change(self, sub_path: str, value: Any, source: ChangeSource = "python") -> None:
        if (parent := self._parent_ref()) is not None:
            parent._notify_change(f"{self._field_name}.{sub_path}", value, source=source)

    def __setitem__(self, key: str, value: Any) -> None:
        self.set(key, value, source="python")

    def set(self, key: str, value: Any, *, source: ChangeSource = "python") -> None:
        """Set a key-value pair and notify watchers with the specified source."""
        bound = self._validate_and_bind(key, value)
        super().__setitem__(key, bound)
        self._notify_change(key, self[key], source=source)

    def setdefault(self, key: str, default: Any = None, *, source: ChangeSource = "python") -> Any:
        if key not in self:
            self.set(key, default, source=source)
        return self[key]

    def update(
        self,
        other: Any = (),
        _source_: ChangeSource = "python",
        **kwargs: Any,
    ) -> None:
        items = other.items() if hasattr(other, "items") else other
        for k, v in items:
            self.set(k, v, source=_source_)
        for k, v in kwargs.items():
            self.set(k, v, source=_source_)

    def __delitem__(self, key: str) -> None:
        self.delete(key, source="python")

    def delete(self, key: str, *, source: ChangeSource = "python") -> None:
        """Delete a key and notify watchers with the specified source."""
        super().__delitem__(key)
        self._notify_change(key, _DELETED, source=source)

    def pop(self, key: str, *args: Any, source: ChangeSource = "python") -> Any:
        existed = key in self
        res = super().pop(key, *args)
        if existed:
            self._notify_change(key, _DELETED, source=source)
        return res

    def clear(self, *, source: ChangeSource = "python") -> None:
        keys = list(self.keys())
        super().clear()
        for k in keys:
            self._notify_change(k, _DELETED, source=source)
