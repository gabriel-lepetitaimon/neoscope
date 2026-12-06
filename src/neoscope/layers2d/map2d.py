from pydantic import Field

from neoscope.base.resources import CachedResource

from ..utils.color_scale import DiscreteColorScale
from ..utils.image import ImageField, UIntMapField
from .layer2d_base import BaseLayer2D


class ColorMapLayer(BaseLayer2D, layer_type="ColorMap"):
    image: CachedResource[ImageField]


# class IntensityMap(BaseLayer2D):
#     map: MapLikeField
#     scale: ColorScale


class LabelMapLayer(BaseLayer2D, layer_type="LabelMap"):
    map: CachedResource[UIntMapField]
    colors: DiscreteColorScale = Field(default_factory=DiscreteColorScale)


# class InstanceMap(BaseLayer2D):
#     map: MapLikeField
#     labels: list[str] | None
#     colors: list[Color] | Color
#     attr: pd.DataFrame
