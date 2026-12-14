from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any, NamedTuple, overload

from pydantic import Field

from .base import ViewerWidget
from .base.base_widget_model import AnyViewerWidget
from .view2d import View2D, View2DGroup

type SliceLike1D = slice | list[int]
type Index1D = int | SliceLike1D
type CellKey = int | tuple[int, int] | str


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
        if isinstance(key, str):
            if "|" in key:
                raise ValueError("Widget name cannot contain '|'")
            if (found := self._key_by_name(key)) is not None:
                return found
            return _CellKey(self._first_free_index(), key) if create_named else None
        idx = self._to_mosaic_id(key)
        return self._key_by_index(idx) or _CellKey(idx)

    def _resolve_indices(self, keys: CellKey | Sequence[CellKey]) -> list[int]:
        items: Sequence[CellKey] = (
            [keys]  # type: ignore
            if isinstance(keys, (str, int))
            or (isinstance(keys, tuple) and len(keys) == 2 and all(isinstance(k, int) for k in keys))
            else keys
        )
        indices: list[int] = []
        for k in items:
            if isinstance(k, str):
                if (mkey := self._key_by_name(k)) is None:
                    raise KeyError(f"No widget named {k!r} in Mosaic")
                indices.append(mkey.mosaic_id)
            else:
                indices.append(self._to_mosaic_id(k))
        return indices

    def _get(self, key: CellKey) -> AnyViewerWidget | None:
        mkey = self._resolve_key(key)
        if mkey is None:
            if isinstance(key, str):
                raise KeyError(f"No widget named {key!r} in Mosaic")
            return None
        return self.widgets.get(str(mkey))

    def _set(self, key: CellKey, value: AnyViewerWidget | None) -> None:
        mkey = self._resolve_key(key, create_named=value is not None)
        if mkey is None:
            return
        if value is None:
            self.widgets.pop(str(mkey), None)
        else:
            self.widgets[str(mkey)] = value

    def rename(self, key: CellKey, new_name: str | None) -> None:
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
    def __getitem__(self, key: CellKey) -> ViewerWidget: ...
    @overload
    def __getitem__(self, key: SliceLike1D | list[tuple[int, int]] | list[str]) -> _CellsList: ...
    @overload
    def __getitem__(self, key: tuple[Index1D, Index1D]) -> _MosaicSlice: ...
    def __getitem__(
        self, key: SliceLike1D | CellKey | list[tuple[int, int]] | list[str] | tuple[Index1D, Index1D]
    ) -> ViewerWidget | None | _CellsList | _MosaicSlice:
        if isinstance(key, str):
            return self._get(key)
        if isinstance(key, Sequence) and not isinstance(key, tuple):
            return _CellsList(self, self._resolve_indices(key))
        return self._slice[key]

    def __setitem__(
        self,
        key: SliceLike1D | CellKey | list[tuple[int, int]] | list[str] | tuple[Index1D, Index1D],
        value: ViewerWidget | None | Sequence[ViewerWidget | None],
    ) -> None:
        if isinstance(key, str):
            if value is not None and not isinstance(value, ViewerWidget):
                raise TypeError("Expected a ViewerWidget or None for named cell assignment")
            self._set(key, value)
        elif isinstance(key, Sequence) and not isinstance(key, tuple):
            _CellsList(self, self._resolve_indices(key))[:] = value
        else:
            self._slice[key] = value

    def iter(self) -> Iterator[ViewerWidget]:
        """Iterate over populated widgets in row-major order."""
        return iter(self._slice)

    def view2d(self, key: CellKey) -> View2D:
        """Return the `View2D` widget at the specified cell key, or None if not a `View2D`."""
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
        view: bool = True,
        cursor: bool = True,
    ) -> None:
        """Sync child widgets matching `keys` (or all widgets if `keys` is None)."""
        target_indices = set(self._resolve_indices(keys)) if keys is not None else None
        group_id = id(keys) if keys is not None else id(self)
        for raw_key, widget in self.widgets.items():
            if target_indices is None or _CellKey.parse(raw_key).mosaic_id in target_indices:
                if hasattr(widget, "transform_group"):
                    widget.transform_group = f"MosaicTransformGroup_{group_id}" if view else None
                if hasattr(widget, "cursor_group"):
                    widget.cursor_group = f"MosaicCursorGroup_{group_id}" if cursor else None

    def highlight(self, keys: CellKey | Sequence[CellKey] | None = None) -> None:
        """Highlight the specified cells."""
        target = set(self._resolve_indices(keys)) if keys is not None else self._slice._indices
        current = set(self.highlighted or ())
        current.update(target)
        self.highlighted = sorted(current)

    def unhighlight(self, keys: CellKey | Sequence[CellKey] | None = None) -> None:
        if keys is None:
            self.highlighted = None
            return
        if not self.highlighted:
            return
        to_remove = set(self._resolve_indices(keys))
        remaining = [i for i in self.highlighted if i not in to_remove]
        self.highlighted = remaining or None


class _CellsList:
    """1D view over an ordered sequence of global cell indices in a `Mosaic`."""

    def __init__(self, mosaic: Mosaic, indices: Sequence[int]) -> None:
        self._mosaic = mosaic
        self._indices = list(indices)

    def _local_to_mosaic(self, id_local: int) -> int:
        total = len(self._indices)
        idx = total + id_local if id_local < 0 else id_local
        if not (0 <= idx < total):
            raise IndexError(f"Linear index {id_local} out of bounds for selection of size {total}")
        return self._indices[idx]

    @overload
    def __getitem__(self, key: int) -> ViewerWidget | None: ...
    @overload
    def __getitem__(self, key: SliceLike1D) -> _CellsList: ...
    def __getitem__(self, key: int | SliceLike1D) -> ViewerWidget | None | _CellsList:
        if isinstance(key, int):
            return self._mosaic._get(self._local_to_mosaic(key))
        if isinstance(key, (slice, Sequence)) and not isinstance(key, (str, bytes)):
            selected = [self._indices[i] for i in _resolve_indices_1D(key, len(self._indices))]
            return _CellsList(self._mosaic, selected)
        raise TypeError(f"Invalid cell selection index: {key!r}")

    def __setitem__(
        self,
        key: int | SliceLike1D,
        value: ViewerWidget | None | Sequence[ViewerWidget | None],
    ) -> None:
        if isinstance(key, int):
            if value is not None and not isinstance(value, ViewerWidget):
                raise TypeError("Expected a ViewerWidget or None for single-cell assignment")
            self._mosaic._set(self._local_to_mosaic(key), value)
            return

        if isinstance(key, (slice, Sequence)) and not isinstance(key, (str, bytes)):
            sub = self[key]
            assert isinstance(sub, _CellsList)
            if value is None or isinstance(value, ViewerWidget):
                for idx in sub._indices:
                    self._mosaic._set(idx, value)
            else:
                items = list(value)
                if len(items) != len(sub):
                    raise ValueError(f"Cannot assign {len(items)} widgets to selection of size {len(sub)}")
                for idx, w in zip(sub._indices, items, strict=True):
                    self._mosaic._set(idx, w)
            return

        raise TypeError(f"Invalid cell selection index: {key!r}")

    def __iter__(self) -> Iterator[ViewerWidget]:
        for idx in self._indices:
            if (w := self._mosaic._get(idx)) is not None:
                yield w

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


class _MosaicSlice(_CellsList):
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
    def __getitem__(self, key: int | tuple[int, int]) -> ViewerWidget | None: ...
    @overload
    def __getitem__(self, key: SliceLike1D) -> _CellsList: ...
    @overload
    def __getitem__(self, key: tuple[Index1D, Index1D]) -> _MosaicSlice: ...
    @overload
    def __getitem__(
        self, key: int | tuple[int, int] | SliceLike1D | tuple[Index1D, Index1D]
    ) -> ViewerWidget | None | _CellsList | _MosaicSlice: ...
    def __getitem__(
        self, key: int | tuple[int, int] | SliceLike1D | tuple[Index1D, Index1D]
    ) -> ViewerWidget | None | _CellsList | _MosaicSlice:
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

    def __setitem__(
        self,
        key: int | tuple[int, int] | SliceLike1D | tuple[Index1D, Index1D],
        value: ViewerWidget | None | Sequence[ViewerWidget | None],
    ) -> None:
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
