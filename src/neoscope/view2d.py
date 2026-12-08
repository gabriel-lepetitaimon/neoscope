from __future__ import annotations

import copy
from collections.abc import Mapping, Sequence
from typing import Literal

from pydantic import Field

from glakit.geometry import IntRect, Point, Rect

from .base import ViewerWidget, command, event_subscribe
from .layers2d.layer2d_base import BaseLayer2D, Layer2D


class View2D(ViewerWidget, widget="View2D"):
    """Model for the View2D widget.

    Layers can be accessed, added and removed using the dictionary-like interface of the model.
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
    def on_click(self, y: int, x: int, modifiers: list[Literal["alt", "ctrl", "shift", "meta"]]) -> None:
        """Event handler for click events on the image.

        Parameters
        ----------
            y (int): The y-coordinate of the click event.
            x (int): The x-coordinate of the click event.
            modifiers (list[Literal['alt', 'ctrl', 'shift', 'meta']]): The modifier keys pressed during the click event.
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

    def add_layer(self, name: str, layer: Layer2D) -> None:
        """Add a layer to the image viewer.

        Parameters
        ----------
            name (str): The name of the layer.
            layer (Layer2D): The layer object to be added.
        """
        if layer.z_index is None:
            if self.layers:
                layer.z_index = max(layer.z_index for layer in self.layers.values() if layer.z_index is not None) + 1
            else:
                layer.z_index = 0
        self.layers[name] = layer

    def __setitem__(self, key, value: Layer2D) -> None:
        self.add_layer(key, value)

    def __getitem__(self, key) -> Layer2D:
        return self.layers[key]

    def __delitem__(self, key) -> None:
        del self.layers[key]


class View2DGroup(tuple[View2D, ...]):
    """Tuple of `View2D` instances supporting batch layer assignment and view commands."""

    def add_layer(self, name: str, layer: Layer2D | Sequence[Layer2D]) -> None:
        if isinstance(layer, (BaseLayer2D, Mapping)):
            for idx, v in enumerate(self):
                v.add_layer(name, layer if idx == 0 else copy.copy(layer))
        else:
            layers = list(layer)
            if len(layers) != len(self):
                raise ValueError(f"Expected {len(self)} layers, got {len(layers)}")
            for v, lyr in zip(self, layers, strict=True):
                v.add_layer(name, lyr)

    def __setitem__(self, key: str, value: Layer2D | Sequence[Layer2D]) -> None:
        self.add_layer(key, value)

    def __delitem__(self, key: str) -> None:
        for v in self:
            del v[key]

    def show_rect(self, rect: IntRect, animate: bool = True) -> None:
        for v in self:
            v.show_rect(rect, animate=animate)
