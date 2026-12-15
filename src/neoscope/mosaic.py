from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any, Literal, NamedTuple, overload

from pydantic import Field

from glakit.typing import DefaultKey, TypedKey

from .base import ViewerWidget
from .base.base_widget_model import AnyViewerWidget
from .view2d import View2D, View2DGroup

type SliceLike1D = slice | list[int]
type Index1D = int | SliceLike1D
type TypedSliceLike1D[W: ViewerWidget] = list[TypedKey[int, W]]
type WidgetKey[W: ViewerWidget] = TypedKey[str, W] | TypedKey[int, W] | TypedKey[tuple[int, int], W]
type CellKey[W: ViewerWidget] = int | tuple[int, int] | str | WidgetKey[W]


class _CellKey(NamedTuple):
    mosaic_id: int
    name: str | None = None

    @classmethod
    def parse(cls, raw_key: str) -> _CellKey:
        if "|" in raw_key:
            idx_str, name = raw_key.split("|", 1)
            return cls(int(idx_str), name)
        return cls(int(raw_key), None)

    def __str__(self) -> str:
        return f"{self.mosaic_id}|{self.name}" if self.name else str(self.mosaic_id)


class Mosaic(ViewerWidget, widget="Mosaic"):
    """Grid layout widget capable of displaying multiple ViewerWidgets (including nested Mosaics)."""

    widgets: dict[str, AnyViewerWidget] = Field(default_factory=dict)
    """Mapping of cell keys (e.g. '0,0' or named keys) to ViewerWidget instances."""

    rows: int = 1
    """Number of grid rows."""

    cols: int = 1
    """Number of grid columns."""

    row_titles: list[str] | None = None
    """Optional row titles displayed on the left of each row."""

    col_titles: list[str] | None = None
    """Optional column titles displayed above each column."""

    highlighted: list[int] | None = None
    """Optional list of cell keys to highlight."""

    def __init__(
        self,
        shape: int | tuple[int, int] | None = None,
        /,
        widgets: Mapping[str, AnyViewerWidget | None] | Sequence[AnyViewerWidget | None] | None = None,
        **data: Any,
    ) -> None:
        match shape:
            case None:
                pass
            case int(n_cols):
                data.setdefault("rows", 1)
                data.setdefault("cols", n_cols)
            case (int(n_rows), int(n_cols)):
                data.setdefault("rows", n_rows)
                data.setdefault("cols", n_cols)
            case _:
                raise TypeError(f"Expected int or (rows, cols) tuple, got {shape!r}")

        capacity = data.get("rows", 1) * data.get("cols", 1)
        match widgets:
            case None:
                pass
            case Mapping():
                if len(widgets) > capacity:
                    raise IndexError(f"Cannot fit {len(widgets)} widgets into Mosaic of capacity {capacity}")
                data["widgets"] = {
                    str(_CellKey(i, name)): w for i, (name, w) in enumerate(widgets.items()) if w is not None
                }
            case Sequence():
                if len(widgets) > capacity:
                    raise IndexError(f"Cannot fit {len(widgets)} widgets into Mosaic of capacity {capacity}")
                data["widgets"] = {str(_CellKey(i)): w for i, w in enumerate(widgets) if w is not None}
            case _:
                raise TypeError(f"Expected dict or sequence for widgets, got {type(widgets).__name__}")
        super().__init__(**data)

    @property
    def shape(self) -> tuple[int, int]:
        return (self.rows, self.cols)

    @property
    def _slice(self) -> _MosaicSlice:
        return _MosaicSlice(self, range(self.rows), range(self.cols))

    def _keys(self) -> Iterator[_CellKey]:
        return (_CellKey.parse(k) for k in self.widgets)

    def _to_mosaic_id(self, key: int | tuple[int, int]) -> int:
        if isinstance(key, int):
            total = self.rows * self.cols
            idx = total + key if key < 0 else key
            if not (0 <= idx < total):
                raise IndexError(f"Linear index {key} out of bounds for Mosaic of size {total}")
            return idx
        r = _resolve_indices_1D(key[0], self.rows)[0]
        c = _resolve_indices_1D(key[1], self.cols)[0]
        return r * self.cols + c

    def _key_by_index(self, key: int | tuple[int, int]) -> _CellKey | None:
        mosaic_id = self._to_mosaic_id(key)
        return next((k for k in self._keys() if k.mosaic_id == mosaic_id), None)

    def _key_by_name(self, name: str) -> _CellKey | None:
        return next((k for k in self._keys() if k.name == name), None)

    def _first_free_index(self) -> int:
        used = {k.mosaic_id for k in self._keys()}
        for i in range(self.rows * self.cols):
            if i not in used:
                return i
        raise IndexError(f"Mosaic of shape {self.shape} is full")

    def _resolve_key(self, key: CellKey, *, create_named: bool = False) -> _CellKey | None:
        if isinstance(key, TypedKey):
            key = key.key
        if isinstance(key, str):
            if "|" in key:
                raise ValueError("Widget name cannot contain '|'")
            if (found := self._key_by_name(key)) is not None:
                return found
            return _CellKey(self._first_free_index(), key) if create_named else None
        idx = self._to_mosaic_id(key)
        return self._key_by_index(idx) or _CellKey(idx)

    def _resolve_indices(self, keys: CellKey[Any] | Sequence[CellKey[Any]]) -> list[TypedKey[int, Any]]:
        items: Sequence[CellKey[Any]] = (
            [keys]  # type: ignore[list-item]
            if isinstance(keys, (str, int, TypedKey))
            or (isinstance(keys, tuple) and len(keys) == 2 and all(isinstance(k, int) for k in keys))
            else keys
        )
        resolved: list[TypedKey[int, Any]] = []
        for k in items:
            raw_k = k.key if isinstance(k, TypedKey) else k
            if isinstance(raw_k, str):
                if (mkey := self._key_by_name(raw_k)) is None:
                    raise KeyError(f"No widget named {raw_k!r} in Mosaic")
                idx = mkey.mosaic_id
            else:
                idx = self._to_mosaic_id(raw_k)
            resolved.append(
                TypedKey(idx, k.type, strict=k.strict) if isinstance(k, TypedKey) else TypedKey(idx, ViewerWidget)
            )
        return resolved

    @overload
    def _get(self, key: CellKey[Any], *, allow_none: Literal[False]) -> AnyViewerWidget: ...
    @overload
    def _get(self, key: CellKey[Any], *, allow_none: Literal[True] = True) -> AnyViewerWidget | None: ...
    def _get(self, key: CellKey[Any], *, allow_none: bool = True) -> AnyViewerWidget | None:
        typed_key = key if isinstance(key, TypedKey) else None
        mkey = self._resolve_key(key)
        if mkey is None:
            if isinstance(key, DefaultKey):
                default_widget = key.get_default()
                self._set(key, default_widget)
                return default_widget
            if isinstance(key, (str, TypedKey)):
                raise KeyError(f"No widget named {str(key)!r} in Mosaic")
            return None
        widget = self.widgets.get(str(mkey))
        if typed_key is not None:
            if widget is None:
                if isinstance(typed_key, DefaultKey):
                    default_widget = typed_key.get_default()
                    self._set(typed_key, default_widget)
                    return default_widget
                if allow_none:
                    return None
                raise KeyError(f"No widget found for key {typed_key.key!r} in Mosaic")
            try:
                return typed_key.validate(widget)
            except TypeError as e:
                raise KeyError(
                    f"Invalid widget type for {typed_key.key!r} (expected: {typed_key.type}, got: {type(widget).__name__})"
                ) from e
        return widget

    def _set(self, key: CellKey, value: AnyViewerWidget | None) -> None:
        if isinstance(key, TypedKey) and value is not None:
            value = key.validate(value)
        mkey = self._resolve_key(key, create_named=value is not None)
        if mkey is None:
            return
        if value is None:
            self.widgets.pop(str(mkey), None)
        else:
            self.widgets[str(mkey)] = value

    def rename(self, key: CellKey, new_name: str | TypedKey[str, Any] | None) -> None:
        if isinstance(key, TypedKey):
            key = key.key
        if isinstance(new_name, TypedKey):
            new_name = new_name.key
        if "|" in (new_name or ""):
            raise ValueError("Widget name cannot contain '|'")
        old_key = self._key_by_name(key) if isinstance(key, str) else self._key_by_index(key)
        if old_key is None or str(old_key) not in self.widgets:
            raise KeyError(f"No widget found for key {key!r}")
        if new_name and (existing := self._key_by_name(new_name)) not in (None, old_key):
            raise ValueError(f"A widget named {new_name!r} already exists in Mosaic")

        new_key = _CellKey(old_key.mosaic_id, new_name or None)
        if new_key != old_key:
            old_raw, new_raw = str(old_key), str(new_key)
            self.widgets = {(new_raw if k == old_raw else k): v for k, v in self.widgets.items()}

    @overload
    def __getitem__[W: ViewerWidget](self, key: WidgetKey[W]) -> W: ...
    @overload
    def __getitem__(self, key: str) -> ViewerWidget: ...
    @overload
    def __getitem__(self, key: int | tuple[int, int]) -> ViewerWidget | None: ...
    @overload
    def __getitem__[W: ViewerWidget](self, key: Sequence[WidgetKey[W]]) -> _CellsList[W]: ...
    @overload
    def __getitem__(self, key: SliceLike1D | list[CellKey[Any]]) -> _CellsList[ViewerWidget]: ...
    @overload
    def __getitem__(self, key: tuple[Index1D, Index1D]) -> _MosaicSlice: ...
    def __getitem__(
        self, key: SliceLike1D | CellKey[Any] | Sequence[CellKey[Any]] | tuple[Index1D, Index1D]
    ) -> ViewerWidget | None | _CellsList[Any] | _MosaicSlice:
        if isinstance(key, (str, TypedKey)):
            return self._get(key)
        if isinstance(key, Sequence) and not isinstance(key, tuple):
            return _CellsList(self, self._resolve_indices(key))
        return self._slice[key]  # type: ignore

    @overload
    def __setitem__[W: ViewerWidget](self, key: WidgetKey[W], value: W | None) -> None: ...
    @overload
    def __setitem__(self, key: str, value: ViewerWidget | None) -> None: ...
    @overload
    def __setitem__[W: ViewerWidget](
        self, key: Sequence[WidgetKey[W]], value: W | None | Sequence[W | None]
    ) -> None: ...
    @overload
    def __setitem__(
        self,
        key: SliceLike1D | CellKey[Any] | Sequence[CellKey[Any]] | tuple[Index1D, Index1D],
        value: ViewerWidget | None | Sequence[ViewerWidget | None],
    ) -> None: ...
    def __setitem__(
        self,
        key: SliceLike1D | CellKey[Any] | Sequence[CellKey[Any]] | tuple[Index1D, Index1D],
        value: ViewerWidget | None | Sequence[ViewerWidget | None],
    ) -> None:
        if isinstance(key, (str, TypedKey)):
            if value is not None and not isinstance(value, ViewerWidget):
                raise TypeError("Expected a ViewerWidget or None for named cell assignment")
            self._set(key, value)
        elif isinstance(key, Sequence) and not isinstance(key, tuple):
            _CellsList(self, self._resolve_indices(key))[:] = value
        else:
            self._slice[key] = value  # type: ignore

    def __delitem__(self, key: SliceLike1D | CellKey | Sequence[CellKey] | tuple[Index1D, Index1D]) -> None:
        self[key] = None

    def iter(self) -> Iterator[ViewerWidget]:
        """Iterate over populated widgets in row-major order."""
        return iter(self._slice)

    @overload
    def view2d[W: View2D](self, key: WidgetKey[W]) -> W: ...
    @overload
    def view2d(self, key: int | tuple[int, int] | str) -> View2D: ...
    def view2d(self, key: CellKey) -> ViewerWidget:
        """Return the widget at the specified cell key, raising KeyError if absent."""
        widget = self._get(key)
        if not isinstance(widget, ViewerWidget):
            raise KeyError(f"No widget found for key {key!r}")
        return widget

    def views2d(self, *, recursive: bool = True) -> View2DGroup:
        """Return all `View2D` widgets in row-major order wrapped in a `View2DGroup`."""
        return self._slice.views2d(recursive=recursive)

    def sync(
        self,
        keys: CellKey | Sequence[CellKey] | None = None,
        *,
        view: bool | Literal["hide-rulers"] = "hide-rulers",
        cursor: bool = True,
    ) -> None:
        """Sync child widgets matching `keys` (or all widgets if `keys` is None)."""
        target_indices = {k.key for k in self._resolve_indices(keys)} if keys is not None else None
        group_id = id(keys) if keys is not None else id(self)
        for raw_key, widget in self.widgets.items():
            key = _CellKey.parse(raw_key)
            if target_indices is None or key.mosaic_id in target_indices:
                if hasattr(widget, "transform_group"):
                    widget.transform_group = f"MosaicTransformGroup_{group_id}" if view else None
                    if view == "hide-rulers":
                        if key.mosaic_id % self.cols != 0 and hasattr(widget, "left_ruler"):
                            widget.left_ruler = False
                        if key.mosaic_id // self.cols != 0 and hasattr(widget, "top_ruler"):
                            widget.top_ruler = False
                if hasattr(widget, "cursor_group"):
                    widget.cursor_group = f"MosaicCursorGroup_{group_id}" if cursor else None

    def highlight(self, keys: CellKey | Sequence[CellKey] | None = None) -> None:
        """Highlight the specified cells."""
        target = {k.key for k in (self._resolve_indices(keys) if keys is not None else self._slice._indices)}
        current = set(self.highlighted or ())
        current.update(target)
        self.highlighted = sorted(current)

    def unhighlight(self, keys: CellKey | Sequence[CellKey] | None = None) -> None:
        if keys is None:
            self.highlighted = None
            return
        if not self.highlighted:
            return
        to_remove = {k.key for k in self._resolve_indices(keys)}
        remaining = [i for i in self.highlighted if i not in to_remove]
        self.highlighted = remaining or None


class _CellsList[W: ViewerWidget]:
    """1D view over an ordered sequence of global cell indices in a `Mosaic`."""

    def __init__(self, mosaic: Mosaic, indices: Sequence[int | TypedKey[int, Any]]) -> None:
        self._mosaic = mosaic
        self._indices: list[TypedKey[int, Any]] = [
            k if isinstance(k, TypedKey) else TypedKey(k, ViewerWidget) for k in indices
        ]

    def _local_to_mosaic(self, id_local: int | TypedKey[int, Any]) -> TypedKey[int, Any]:
        raw_local = id_local.key if isinstance(id_local, TypedKey) else id_local
        total = len(self._indices)
        idx = total + raw_local if raw_local < 0 else raw_local
        if not (0 <= idx < total):
            raise IndexError(f"Linear index {raw_local} out of bounds for selection of size {total}")
        base = self._indices[idx]
        return TypedKey(base.key, id_local.type, strict=id_local.strict) if isinstance(id_local, TypedKey) else base

    @overload
    def __getitem__[T: ViewerWidget](self, key: TypedKey[int, T]) -> T: ...
    @overload
    def __getitem__[T: ViewerWidget](self, key: list[TypedKey[int, T]]) -> _CellsList[T]: ...
    @overload
    def __getitem__(self, key: int) -> W | None: ...
    @overload
    def __getitem__(self, key: SliceLike1D) -> _CellsList[W]: ...
    def __getitem__(self, key: int | SliceLike1D | TypedKey[int, Any] | list[TypedKey[int, Any]]) -> Any:
        if isinstance(key, (int, TypedKey)):
            return self._mosaic._get(self._local_to_mosaic(key))
        if isinstance(key, slice):
            selected = [self._indices[i] for i in _resolve_indices_1D(key, len(self._indices))]
            return _CellsList(self._mosaic, selected)
        if isinstance(key, list):
            selected = [self._local_to_mosaic(item) for item in key]
            return _CellsList(self._mosaic, selected)
        raise TypeError(f"Invalid cell selection index: {key!r}")

    @overload
    def __setitem__[T: ViewerWidget](self, key: TypedKey[int, T], value: T | None) -> None: ...
    @overload
    def __setitem__[T: ViewerWidget](
        self, key: list[TypedKey[int, T]], value: T | None | Sequence[T | None]
    ) -> None: ...
    @overload
    def __setitem__(self, key: int | SliceLike1D, value: W | None | Sequence[W | None]) -> None: ...
    def __setitem__(self, key: int | SliceLike1D | TypedKey[int, Any] | list[TypedKey[int, Any]], value: Any) -> None:
        if isinstance(key, (int, TypedKey)):
            if value is not None and not isinstance(value, ViewerWidget):
                raise TypeError("Expected a ViewerWidget or None for single-cell assignment")
            self._mosaic._set(self._local_to_mosaic(key), value)
            return

        if isinstance(key, (slice, list)):
            sub = self[key]  # type: ignore[index]
            assert isinstance(sub, _CellsList)
            if value is None or isinstance(value, ViewerWidget):
                for cell in sub._indices:
                    self._mosaic._set(cell, value)
            else:
                items = list(value)
                if len(items) != len(sub):
                    raise ValueError(f"Cannot assign {len(items)} widgets to selection of size {len(sub)}")
                for cell, w in zip(sub._indices, items, strict=True):
                    self._mosaic._set(cell, w)
            return

        raise TypeError(f"Invalid cell selection index: {key!r}")

    def __iter__(self) -> Iterator[W]:
        for cell in self._indices:
            if (w := self._mosaic._get(cell)) is not None:
                yield w  # type: ignore[misc]

    def __len__(self) -> int:
        return len(self._indices)

    def views2d(self, *, recursive: bool = True) -> View2DGroup:
        """Return all `View2D` widgets in this selection wrapped in a `View2DGroup`."""
        collected: list[View2D] = []
        for widget in self:
            if isinstance(widget, View2D):
                collected.append(widget)
            elif recursive and isinstance(widget, Mosaic):
                collected.extend(widget.views2d(recursive=True))
        return View2DGroup(collected)

    def sync(self, view: bool = True, cursor: bool = True) -> None:
        """Sync widgets belonging to this selection."""
        self._mosaic.sync(self._indices, view=view, cursor=cursor)

    def highlight(self) -> None:
        self._mosaic.highlight(self._indices)

    def unhighlight(self) -> None:
        self._mosaic.unhighlight(self._indices)


class _MosaicSlice(_CellsList[ViewerWidget]):
    """2D sub-grid view of a `Mosaic`, extending `_CellsList` with 2D `(row, col)` indexing."""

    def __init__(self, mosaic: Mosaic, rows: Sequence[int], cols: Sequence[int]) -> None:
        self._rows = list(rows)
        self._cols = list(cols)
        super().__init__(mosaic, [r * mosaic.cols + c for r in self._rows for c in self._cols])

    @property
    def shape(self) -> tuple[int, int]:
        return (len(self._rows), len(self._cols))

    def _row_col_to_mosaic(self, r_local: int, c_local: int) -> int:
        return self._rows[r_local] * self._mosaic.cols + self._cols[c_local]

    @overload
    def __getitem__[W: ViewerWidget](self, key: TypedKey[int, W] | TypedKey[tuple[int, int], W]) -> W: ...
    @overload
    def __getitem__(self, key: int | tuple[int, int]) -> ViewerWidget | None: ...
    @overload
    def __getitem__(self, key: SliceLike1D) -> _CellsList[ViewerWidget]: ...
    @overload
    def __getitem__(self, key: tuple[Index1D, Index1D]) -> _MosaicSlice: ...
    def __getitem__(
        self,
        key: int
        | tuple[int, int]
        | SliceLike1D
        | tuple[Index1D, Index1D]
        | TypedKey[int, Any]
        | TypedKey[tuple[int, int], Any],
    ) -> Any:
        if isinstance(key, TypedKey):
            widget = self[key.key]
            if widget is None:
                raise KeyError(f"No widget found for key {key.key!r}")
            return key.validate(widget)
        if isinstance(key, tuple) and len(key) == 2:
            r_sel, c_sel = key
            if isinstance(r_sel, int) and isinstance(c_sel, int):
                r = _resolve_indices_1D(r_sel, len(self._rows))[0]
                c = _resolve_indices_1D(c_sel, len(self._cols))[0]
                return self._mosaic._get(self._row_col_to_mosaic(r, c))
            sub_rows = [self._rows[i] for i in _resolve_indices_1D(r_sel, len(self._rows))]
            sub_cols = [self._cols[j] for j in _resolve_indices_1D(c_sel, len(self._cols))]
            return _MosaicSlice(self._mosaic, sub_rows, sub_cols)
        return super().__getitem__(key)

    @overload
    def __setitem__[W: ViewerWidget](self, key: TypedKey[int, W], value: W | None) -> None: ...
    @overload
    def __setitem__[W: ViewerWidget](self, key: TypedKey[tuple[int, int], W], value: W | None) -> None: ...
    @overload
    def __setitem__[W: ViewerWidget](
        self,
        key: int | tuple[int, int] | SliceLike1D | tuple[Index1D, Index1D],
        value: W | None | Sequence[W | None],
    ) -> None: ...
    def __setitem__(  # type: ignore[override]
        self,
        key: int
        | tuple[int, int]
        | SliceLike1D
        | tuple[Index1D, Index1D]
        | TypedKey[int, Any]
        | TypedKey[tuple[int, int], Any],
        value: Any,
    ) -> None:
        if isinstance(key, TypedKey):
            self[key.key] = key.validate(value) if value is not None else None
            return

        if isinstance(key, tuple) and len(key) == 2:
            r_sel, c_sel = key
            if isinstance(r_sel, int) and isinstance(c_sel, int):
                if value is not None and not isinstance(value, ViewerWidget):
                    raise TypeError("Expected a ViewerWidget or None for single-cell assignment")
                r = _resolve_indices_1D(r_sel, len(self._rows))[0]
                c = _resolve_indices_1D(c_sel, len(self._cols))[0]
                self._mosaic._set(self._row_col_to_mosaic(r, c), value)
                return

            sub = self[r_sel, c_sel]
            assert isinstance(sub, _MosaicSlice)
            sub[:] = value
            return

        super().__setitem__(key, value)


def _resolve_indices_1D(selector: Index1D, size: int) -> list[int]:
    """Normalize an int, slice, or list[int] selector into validated non-negative indices."""
    if isinstance(selector, int):
        idx = size + selector if selector < 0 else selector
        if not (0 <= idx < size):
            raise IndexError(f"Index {selector} out of bounds for axis of size {size}")
        return [idx]
    if isinstance(selector, slice):
        return list(range(*selector.indices(size)))
    if isinstance(selector, list):
        out: list[int] = []
        for item in selector:
            idx = size + item if item < 0 else item
            if not (0 <= idx < size):
                raise IndexError(f"Index {item} out of bounds for axis of size {size}")
            out.append(idx)
        return out
    raise TypeError(f"Invalid index type: {type(selector).__name__}")
