from glakit.geometry import Rect

from .base import BaseWidgetModel, CachedResource, command, computed_field, event_subscribe
from .utils.image import ImageField


class ImageViewer(BaseWidgetModel, widget="ImageViewer"):
    """Model for the ImageViewer widget."""

    image: CachedResource[ImageField]
    """The image to be displayed in the viewer."""

    @computed_field("image")
    @property
    def domain(self) -> Rect:
        """The scene domain derived from the image dimensions."""
        if self.image is not None:
            return Rect((0, 0), (self.image.shape[0], self.image.shape[1]))
        else:
            return Rect.empty()

    @event_subscribe("click")
    def on_click(self, y: float, x: float) -> None:
        """Event handler for click events on the image.

        Args:
            y (float): The y-coordinate of the click event.
            x (float): The x-coordinate of the click event.
        """

    @command("onResetView")
    def reset_view(self, animate: bool = True) -> None:
        """Reset the view to the default zoom and position."""

    @command("onEnsureVisible")
    def ensure_visible(self, rect: Rect, animate: bool = True) -> None:
        """Ensure that the specified rectangle is visible in the view.

        Args:
            rect (Rect): The rectangle to make visible.
            animate (bool): Whether to animate the transition. Defaults to True.
        """
