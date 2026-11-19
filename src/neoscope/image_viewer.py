from pydantic import computed_field

from glakit.geometry import Rect

from .base import BaseWidgetModel, event
from .base.resources import CachedResource
from .utils.image import ImageField


class ImageViewer(BaseWidgetModel, widget="ImageViewer"):
    """Model for the ImageViewer widget."""

    image: CachedResource[ImageField]

    @computed_field
    @property
    def domain(self) -> Rect:
        """Compute the domain of the image based on its dimensions."""
        if self.image is not None:
            return Rect((0, 0), (self.image.shape[0], self.image.shape[1]))
        else:
            return Rect.empty()

    @event("click")
    def on_click(self, y: int, x: int) -> None:
        """Event handler for click events on the image.

        Args:
            y (int): The y-coordinate of the click event.
            x (int): The x-coordinate of the click event.
        """
        pass
