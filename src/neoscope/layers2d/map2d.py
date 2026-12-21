import numpy as np
from pydantic import Field

from ..utils.color_scale import DiscreteColorScale, DiscreteColorScaleField
from ..utils.image import CachedImageField, CachedUIntMapField
from .layer2d_base import BaseLayer2D

EMPTY_MAP = np.zeros((1, 1), dtype=np.uint8)


class ColorMapLayer(BaseLayer2D, layer_type="ColorMap"):
    image: CachedImageField = Field(default=EMPTY_MAP)  # type: ignore

    _parameters = ("brightness",)
    brightness: float = Field(default=1.0, ge=0.0, le=10.0)
    """Brightness factor for the image. Less than 1 darkens the image, and greater than 1 brightens the image."""


# class IntensityMap(BaseLayer2D):
#     map: MapLikeField
#     scale: ColorScale


class LabelMapLayer(BaseLayer2D, layer_type="LabelMap"):
    map: CachedUIntMapField = Field(default=EMPTY_MAP)  # type: ignore

    _parameters = ("colors",)
    colors: DiscreteColorScaleField = Field(default_factory=DiscreteColorScale.default)  # pyright: ignore[reportAssignmentType]


# class InstanceMap(BaseLayer2D):
#     map: MapLikeField
#     labels: list[str] | None
#     colors: list[Color] | Color
#     attr: pd.DataFrame
