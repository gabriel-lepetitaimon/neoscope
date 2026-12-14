from pydantic import Field

from ..utils.color_scale import DiscreteColorScale, DiscreteColorScaleField
from ..utils.image import CachedImageField, CachedUIntMapField
from .layer2d_base import BaseLayer2D


class ColorMapLayer(BaseLayer2D, layer_type="ColorMap"):
    image: CachedImageField

    _parameters = ("brightness",)
    brightness: float = Field(default=1.0, ge=0.0, le=10.0)


# class IntensityMap(BaseLayer2D):
#     map: MapLikeField
#     scale: ColorScale


class LabelMapLayer(BaseLayer2D, layer_type="LabelMap"):
    map: CachedUIntMapField

    _parameters = ("colors",)
    colors: DiscreteColorScaleField = Field(default_factory=DiscreteColorScale)  # pyright: ignore[reportAssignmentType]


# class InstanceMap(BaseLayer2D):
#     map: MapLikeField
#     labels: list[str] | None
#     colors: list[Color] | Color
#     attr: pd.DataFrame
