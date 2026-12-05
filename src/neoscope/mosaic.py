from __future__ import annotations

from pydantic import Field

from neoscope.base.base_widget_model import AnyViewerWidget

from .base import ViewerWidget


class Mosaic(ViewerWidget, widget="Mosaic"):
    """Grid layout widget capable of displaying multiple ViewerWidgets (including nested Mosaics)."""

    widgets: dict[str, AnyViewerWidget] = Field(default_factory=dict)
    """Mapping of cell keys (e.g. '0,0' or named keys) to ViewerWidget instances."""

    rows: int = 1
    """Number of grid rows."""

    cols: int = 1
    """Number of grid columns."""

    row_headers: list[str] | None = None
    """Optional row titles displayed on the left of each row."""

    col_headers: list[str] | None = None
    """Optional column titles displayed above each column."""

    highlighted: list[str] | None = None

    def __setitem__(self, key: str | tuple[int, int], widget: ViewerWidget) -> None:
        k = f"{key[0]},{key[1]}" if isinstance(key, tuple) else key
        self.widgets[k] = widget

    def __getitem__(self, key: str | tuple[int, int]) -> ViewerWidget:
        k = f"{key[0]},{key[1]}" if isinstance(key, tuple) else key
        return self.widgets[k]

    def __delitem__(self, key: str | tuple[int, int]) -> None:
        k = f"{key[0]},{key[1]}" if isinstance(key, tuple) else key
        del self.widgets[k]

    def sync(self, view: bool = True, cursor: bool = True) -> None:
        """Sync all child widgets."""
        for widget in self.widgets.values():
            if hasattr(widget, "transformGroup"):
                widget.transformGroup = f"MosaicTransformGroup_{id(self)}" if view else None
            if hasattr(widget, "cursorGroup"):
                widget.cursorGroup = f"MosaicCursorGroup_{id(self)}" if cursor else None
