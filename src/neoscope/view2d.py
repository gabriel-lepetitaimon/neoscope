from __future__ import annotations

import copy
from collections.abc import Mapping, Sequence
from typing import Any, Literal, overload

from pydantic import Field

from glakit.geometry import IntRect, Point, Rect
from glakit.typing import TypedKey

from .base import ClickEvent, ViewerWidget, command, event_subscribe
from .layers2d.layer2d_base import BaseLayer2D, Layer2D, _LayerContainerMixin


class View2D(_LayerContainerMixin, ViewerWidget, widget="View2D"):
    """Model for the View2D widget.

    Layers can be accessed, added and removed using the dictionary-like interface of the model,
    including dotted paths for nested GroupLayers (e.g. ``view["group.sublayer"]``).
    """

    layers: dict[str, Layer2D] = Field(default_factory=dict)
    """ A dictionary of layers to be displayed in the image viewer. The keys are the layer names, and the values are the layer objects. Each layer can be of a different type, such as ColorMap, IntensityMap, LabelMap, or InstanceMap. The layers will be rendered according to their z_index. """

    domain: IntRect | None = None
    """ The domain of the image viewer, defined by a rectangle. This is the default visible area of the viewer (even though the user may pan and zoom outside if the layers bounding box is larger). If not set, the domain will be automatically determined based on the layers added to the viewer. """

    left_ruler: bool = True
    """ Whether to display the left ruler. """

    top_ruler: bool = True
    """ Whether to display the top ruler. """

    transform_group: str | int | None = None
    """ The transform group for the view. This allows multiple widgets to share the same zoom and pan state. If not set, the view will have its own independent transform state. """

    cursor_group: str | int | None = None
    """ The cursor group for the view. This allows multiple widgets to share the same cursor state. If not set, the view will have its own independent cursor state. """

    @event_subscribe("click")
    def on_click(self, click: ClickEvent) -> None:
        """Event handler for click events on the image.

        Parameters
        ----------
            event (ClickEvent): The click event data containing coordinates, modifiers, and pressed buttons.
        """

    @event_subscribe("hover")
    def on_hover(self, hover: ClickEvent) -> None:
        """Event handler for hover events on the image.

        Parameters
        ----------
            event (ClickEvent): The hover event data containing coordinates, modifiers, and pressed buttons.
        """

    @command("onSetView")
    def set_view(
        self, rect: Rect, animate: bool = True, allow_zoom: Literal["in-out", "in", "out", "none"] = "in-out"
    ) -> None:
        """Zoom the view to the specified scene rectangular region.

        Parameters
        ----------
            rect (Rect): The rectangular region to zoom to.
            animate (bool, optional): Whether to animate the zoom. Defaults to True.
            allow_zoom (Literal['in-out', 'in', 'out', 'none'], optional): The allowed zoom direction. Defaults to 'in-out'.
        """

    @command("onCenterView")
    def center_view(self, center: Point, animate: bool = True) -> None:
        """Center the view on the specified scene point."""

    @command("onResetView")
    def reset_view(self, animate: bool = True) -> None:
        """Reset the view to the default zoom and position."""


class View2DGroup(tuple[View2D, ...]):
    """Tuple of `View2D` instances supporting batch layer assignment and view commands."""

    def add_layer[L: BaseLayer2D](self, name: str | TypedKey[str, L], layer: L | Sequence[L]) -> None:
        if isinstance(layer, (BaseLayer2D, Mapping)):
            for idx, v in enumerate(self):
                v.add_layer(name, layer if idx == 0 else copy.copy(layer))
        else:
            layers = list(layer)
            if len(layers) != len(self):
                raise ValueError(f"Expected {len(self)} layers, got {len(layers)}")
            for v, lyr in zip(self, layers, strict=True):
                v.add_layer(name, lyr)

    @overload
    def __getitem__[L: BaseLayer2D](self, key: TypedKey[str, L]) -> tuple[L, ...]: ...
    @overload
    def __getitem__(self, key: str) -> tuple[BaseLayer2D, ...]: ...
    @overload
    def __getitem__(self, key: int) -> View2D: ...
    @overload
    def __getitem__(self, key: slice) -> View2DGroup: ...
    def __getitem__(self, key: int | slice | str | TypedKey[str, Any]) -> Any:  # type: ignore[override]
        if isinstance(key, (str, TypedKey)):
            return tuple(v[key] for v in self)
        if isinstance(key, slice):
            return View2DGroup(super().__getitem__(key))
        return super().__getitem__(key)

    def __setitem__[L: BaseLayer2D](self, key: str | TypedKey[str, L], value: L | Sequence[L]) -> None:
        self.add_layer(key, value)

    def __delitem__(self, key: str | TypedKey[str, Any]) -> None:
        for v in self:
            del v[key]

    def show_rect(self, rect: IntRect, animate: bool = True) -> None:
        for v in self:
            v.show_rect(rect, animate=animate)
