from typing import Literal

from glakit.geometry import Point, Rect

from .base import CachedResource, ClickEvent, ViewerWidget, command, computed_field, event_subscribe
from .utils.image import ImageField


class ImageViewer(ViewerWidget, widget="ImageViewer"):
    """Model for the ImageViewer widget."""

    image: CachedResource[ImageField]
    """The image to be displayed in the viewer."""

    transformGroup: str | int | None = None
    """ The transform group for the view. This allows multiple widgets to share the same zoom and pan state. If not set, the view will have its own independent transform state. """

    cursorGroup: str | int | None = None
    """ The cursor group for the view. This allows multiple widgets to share the same cursor state. If not set, the view will have its own independent cursor state. """

    @computed_field("image")
    @property
    def domain(self) -> Rect:
        """The scene domain derived from the image dimensions."""
        if self.image is not None:
            return Rect((0, 0), (self.image.shape[0], self.image.shape[1]))
        else:
            return Rect.empty()

    @event_subscribe("click")
    def on_click(self, click: ClickEvent) -> None:
        """Event handler for click events on the image.

        Parameters
        ----------
            event (ClickEvent): The click event data containing coordinates, modifiers, and pressed buttons.
        """

    @command("onResetView")
    def reset_view(self, animate: bool = True) -> None:
        """Reset the view to the default zoom and position."""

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
