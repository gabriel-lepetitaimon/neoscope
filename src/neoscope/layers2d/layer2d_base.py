from typing import Annotated, Any, ClassVar, Literal

from pydantic import Field, SerializeAsAny, WrapValidator

from glakit.geometry import Point, Rect, RectLike
from glakit.transform import AffineTransform, AffineTransformLike

from ..base import BaseModel
from ..base.fields import AbsRelPointField, Coerced

type TransformMatrix = tuple[tuple[float, float, float], tuple[float, float, float]]
# fmt: off
type BlendMode = Literal[
    "normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light",
    "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "plus-darker", "plus-lighter"
]
# fmt: on


class BaseLayer2D(BaseModel):
    _layer_types_registry: ClassVar[dict[str, type["BaseLayer2D"]]] = {}

    def __init_subclass__(cls, *, layer_type: str, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        # 1. Dynamically inject the appropriate Literal annotation for the field layer_type
        cls.__annotations__["layer_type"] = Literal[layer_type]  # type: ignore
        cls.layer_type = layer_type

        # 2. Register the subclass in the registry
        BaseLayer2D._layer_types_registry[layer_type] = cls

    # TODO: mark blend_mode, opacity and visibility as LayerParameter
    blend_mode: BlendMode = Field(default="normal")
    opacity: float = 1.0

    transform: Coerced[AffineTransform | Rect, AffineTransformLike | RectLike] = Field(
        default_factory=AffineTransform.identity
    )  # pyright: ignore[reportAssignmentType]

    transform_origin: AbsRelPointField = (Point(0, 0), "abs")  # pyright: ignore[reportAssignmentType]
    visibility: bool = True
    z_index: int | None = None


# Layer Parameters:
#   valid_types: int (min, max), float (min, max), literal (list of str), str, color, color scale
#   label (str)


def validate_layer(value: Any, handler: Any) -> BaseLayer2D:
    """Validate that the provided value is a valid BaseLayer2D instance or a dictionary that can be deserialized into one."""
    # 0. Handle BaseLayer2D instances (both current class and stale hot-reloaded instances)
    layer_type = getattr(value, "layer_type", None)
    if isinstance(layer_type, str) and layer_type in BaseLayer2D._layer_types_registry:
        target_cls = BaseLayer2D._layer_types_registry[layer_type]
        if type(value) is not target_cls:
            return target_cls.reconstruct_from(value)
        return value

    # 1. For dictionaries, we check for the 'layer_type' key and delegate validation to the appropriate subclass
    if isinstance(value, dict):
        layer_type = value.get("layer_type")
        if layer_type is None:
            raise ValueError("Missing 'layer_type' in the provided dictionary.")
        if not isinstance(layer_type, str):
            raise ValueError(f"'layer_type' must be a string, got {type(layer_type).__name__}.")  # noqa: TRY004
        target_cls = BaseLayer2D._layer_types_registry.get(layer_type)

        if target_cls is None:
            raise ValueError(
                f'Unknown layer type "{layer_type}".'
                f"Available types are {list(BaseLayer2D._layer_types_registry.keys())}"
            )

        # Delegate validation to specific subclass (ex: ColorMapLayer)
        return target_cls.model_validate(value)

    # 2. Otherwise we delegate to the default handler, which will raise an error if the value is not valid
    return handler(value)


# On crée un type réutilisable combinant validation dynamique et sérialisation complète
Layer2D = Annotated[SerializeAsAny[BaseLayer2D], WrapValidator(validate_layer)]
