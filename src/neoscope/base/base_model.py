from __future__ import annotations

import functools
import types
from collections.abc import Callable, Generator, Iterator, Sequence
from contextlib import contextmanager
from typing import Annotated, Any, Self, Union, get_args, get_origin

import pydantic

from neoscope.utils import ContextFlag

_DELETED = {"__deleted__": True}


def is_deleted(value: Any) -> bool:
    return value is _DELETED or (isinstance(value, dict) and value.get("__deleted__") is True)


class BaseModel(pydantic.BaseModel):
    """A base model that watches for changes in its fields and triggers a callback."""

    model_config = pydantic.ConfigDict(validate_assignment=True)

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._watchers: list[tuple[str, bool, Any]] = []
        self._silence_change_notifications = ContextFlag()
        for field_name in self.model_all_fields():
            self._bind_field_watcher(field_name, getattr(self, field_name))

    @classmethod
    def _is_subclass(cls, tp: Any) -> bool:
        """Check if a type (potentially Annotated or Union) inherits from BaseModel."""
        origin = get_origin(tp)
        if origin is Annotated:
            return cls._is_subclass(get_args(tp)[0])
        if origin in (Union, types.UnionType):
            return any(cls._is_subclass(arg) for arg in get_args(tp))
        return isinstance(tp, type) and issubclass(tp, BaseModel)

    @classmethod
    def model_all_fields(cls) -> dict[str, pydantic.fields.FieldInfo | pydantic.fields.ComputedFieldInfo]:
        """Get all fields of the model, including computed fields."""
        return {**cls.model_fields, **cls.model_computed_fields}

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
        """Indique si le champ est déclaré comme un dictionnaire de BaseModel (recordOf)."""
        return cls._get_watched_dict_adapter(field_name) is not None

    def _bind_field_watcher(self, field_name: str, value: Any) -> None:
        """Bind a watcher to a field if the value is a BaseModel or a dict. This allows nested models to notify the parent model of changes."""
        if isinstance(value, BaseModel):
            value.on_change(self._notify_watchers, prefix=f"{field_name}.", silenceable=False)
        elif isinstance(value, dict) and not isinstance(value, _WatchedDict):
            adapter = type(self)._get_watched_dict_adapter(field_name)
            # Only dictionaries whose value type inherits from BaseModel are wrapped
            if adapter is not None:
                watched = _WatchedDict(
                    value,
                    on_mutate=lambda sub_key, sub_val, f=field_name: self._notify_watchers(
                        f"{f}.{sub_key}" if sub_key else f, sub_val
                    ),
                    on_delete=lambda sub_key, f=field_name: self._notify_watchers(f"{f}.{sub_key}", _DELETED),
                    value_adapter=adapter,
                )
                # Inplace the watched dict directly in the dict. Using setattr here would trigger the pydantic validator
                # which would cast the _WatchedDict back to a regular dict.
                self.__dict__[field_name] = watched  # type: ignore

    def on_change(self, callback: Callable[[str, Any], None], prefix: str = "", silenceable: bool = False) -> None:
        """Add a watcher callback that will be called when the model changes.
        The callback will be called with the name of the field that changed and its new value.
        """
        self._watchers.append((prefix, silenceable, callback))

    def notify_field_changed(self, field_name: str) -> None:
        """Force the sending of a notification for a modified atomic field in place (e.g., list, simple dict, ndarray)."""
        if field_name in type(self).model_all_fields():
            self._notify_watchers(field=field_name, value=getattr(self, field_name))

    @contextmanager
    def mutate(self, field_name: str) -> Generator[Any]:
        """Context manager allowing to mutate an atomic field in place and notify on exit.

        Example
        -------
        >>> class MyModel(BaseModel):
        ...     my_list: list[int] = []
        ...
        >>> m = MyModel()
        >>> with m.mutate("my_list") as my_list:
        ...     my_list.append(1)
        ... # The watcher will be notified of the change to 'my_list' when exiting the context.
        """
        yield getattr(self, field_name)
        self.notify_field_changed(field_name)

    def _notify_watchers(self, field: str, value: Any) -> None:
        """Notify all watchers of a change in the model."""
        for watcher_prefix, silenceable, watcher in self._watchers:
            # watcher = watcher_ref()
            if watcher is not None and (not silenceable or not self._silence_change_notifications):
                watcher(f"{watcher_prefix}{field}", value)

    def __setattr__(self, name: str, value: Any) -> None:
        if name in type(self).model_fields:
            old_value = getattr(self, name, None)
            super().__setattr__(name, value)  # Set value applying pydantic validation
            new_value = getattr(self, name)

            self._bind_field_watcher(name, new_value)
            if old_value is not new_value:
                self._notify_watchers(field=name, value=new_value)
        else:
            super().__setattr__(name, value)

    def serialize_field(self, field_path: str | Sequence[str]) -> Any:
        if isinstance(field_path, str):
            field_path = field_path.split(".")
        include: Any = functools.reduce(lambda acc, f: {f: acc}, reversed(field_path), True)

        curr = self.model_dump(mode="json", include=include)
        for f in field_path:
            curr = curr[f]

        return curr

    def dump_flat_json(self, *, sep: str = ".", prefix: str = "") -> dict[str, Any]:
        """Aplatit le modèle pour l'état initial complet."""
        flat: dict[str, Any] = {}
        serialized = self.model_dump(mode="json")

        for field_name in self.model_all_fields():
            key = f"{prefix}{sep}{field_name}" if prefix else field_name
            val = getattr(self, field_name)
            ser_val = serialized.get(field_name)

            if isinstance(val, BaseModel):
                flat.update(val.dump_flat_json(sep=sep, prefix=key))
            elif isinstance(val, dict) and any(isinstance(v, BaseModel) for v in val.values()):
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
    """Retourne le type de valeur V si l'annotation est un dict[str, V] où V est un BaseModel, sinon None."""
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


class _WatchedDict(dict):
    """Dictionnaire observable séparant mutations et suppressions."""

    def __init__(
        self,
        initial: dict[str, Any],
        on_mutate: Callable[[str, Any], None],
        on_delete: Callable[[str], None],
        value_adapter: pydantic.TypeAdapter[Any] | None = None,
    ):
        super().__init__()
        self._on_mutate = on_mutate
        self._on_delete = on_delete
        self._value_adapter = value_adapter
        for k, v in initial.items():
            super().__setitem__(k, self._wrap_item(k, v))

    def _validate_and_wrap(self, key: str, value: Any) -> Any:
        if self._value_adapter is not None:
            value = self._value_adapter.validate_python(value)
        return self._wrap_item(key, value)

    def _wrap_item(self, key: str, value: Any) -> Any:
        if isinstance(value, BaseModel):
            value.on_change(self._on_mutate, prefix=f"{key}.", silenceable=False)
        return value

    def __setitem__(self, key: str, value: Any) -> None:
        wrapped = self._validate_and_wrap(key, value)
        super().__setitem__(key, wrapped)
        self._on_mutate(key, wrapped)

    def update(self, other: Any = (), **kwargs: Any) -> None:
        items = other.items() if hasattr(other, "items") else other
        for k, v in items:
            self[k] = v
        for k, v in kwargs.items():
            self[k] = v

    def __delitem__(self, key: str) -> None:
        super().__delitem__(key)
        self._on_delete(key)

    def pop(self, key: str, *args: Any) -> Any:
        existed = key in self
        res = super().pop(key, *args)
        if existed:
            self._on_delete(key)
        return res

    def clear(self) -> None:
        keys = list(self.keys())
        super().clear()
        for k in keys:
            self._on_delete(k)
