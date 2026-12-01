from __future__ import annotations

from typing import Literal

from glakit.geometry import IntRect
from pydantic import Field

from .base import ViewerWidget, command, event_subscribe
from .layers2d.layer2d_base import Layer2D


class View2D(ViewerWidget, widget="View2D"):
    """Model for the View2D widget.

    Layers can be accessed, added and removed using the dictionary-like interface of the model.
    """

    layers: dict[str, Layer2D] = Field(default_factory=dict)
    """ A dictionary of layers to be displayed in the image viewer. The keys are the layer names, and the values are the layer objects. Each layer can be of a different type, such as ColorMap, IntensityMap, LabelMap, or InstanceMap. The layers will be rendered according to their z_index. """

    domain: IntRect | None = None
    """ The domain of the image viewer, defined by a rectangle. This is the default visible area of the viewer (even though the user may pan and zoom outside if the layers bounding box is larger). If not set, the domain will be automatically determined based on the layers added to the viewer. """

    leftRuler: bool = True
    """ Whether to display the left ruler. """

    topRuler: bool = True
    """ Whether to display the top ruler. """

    transformGroup: str | int | None = None
    """ The transform group for the view. This allows multiple widgets to share the same zoom and pan state. If not set, the view will have its own independent transform state. """

    cursorGroup: str | int | None = None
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

    @command("onShowRect")
    def show_rect(self, rect: IntRect, animate: bool = True) -> None:
        """Zoom the view to the specified scene rectangular region."""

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
