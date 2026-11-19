from typing import Literal

import pandas as pd
from pydantic import Field, computed_field

from glakit.geometry import Rect

from ..utils.color_scale import DiscreteColorScale
from ..utils.image import ImageField, UIntMapField
from .layer2d_base import BaseLayer2D


class ColorMapLayer(BaseLayer2D, layer_type="ColorMap"):
    image: ImageField

    @computed_field
    @property
    def bbox(self) -> Rect:
        """Compute the bounding box of the image layer based on its dimensions."""
        if self.image is not None:
            height, width = self.image.shape[:2]
            return Rect((0, 0), (width - 1, height - 1))
        else:
            return Rect.empty()


# class IntensityMap(BaseLayer2D):
#     map: MapLikeField
#     scale: ColorScale


class LabelMapLayer(BaseLayer2D, layer_type="LabelMap"):
    map: UIntMapField
    colors: DiscreteColorScale = Field(default_factory=DiscreteColorScale)

    @computed_field
    @property
    def bbox(self) -> Rect:
        """Compute the bounding box of the image layer based on its dimensions."""
        if self.map is not None:
            height, width = self.map.shape[:2]
            return Rect((0, 0), (width - 1, height - 1))
        else:
            return Rect.empty()


# class InstanceMap(BaseLayer2D):
#     map: MapLikeField
#     labels: list[str] | None
#     colors: list[Color] | Color
#     attr: pd.DataFrame
