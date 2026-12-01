from typing import Annotated, Any, ClassVar, Literal

from pydantic import Field, SerializeAsAny, WrapValidator, computed_field

from glakit.geometry import IntRect, Rect

from ..base import BaseModel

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

    @computed_field
    @property
    def bbox(self) -> Rect:
        raise NotImplementedError(
            "Subclasses must implement the 'bbox' property to return the bounding box of the layer."
        )

    # TODO: mark blend_mode, opacity and visibility as LayerParameter
    blend_mode: BlendMode = Field(default="normal")
    opacity: float = 1.0
    transform: TransformMatrix = Field(default=((1, 0, 0), (0, 1, 0)))
    transform_origin: tuple[float, float, Literal["absolute", "relative"]] = Field(default=(0, 0, "absolute"))
    visibility: bool = True
    z_index: int | None = None


# Layer Parameters:
#   valid_types: int (min, max), float (min, max), literal (list of str), str, color, color scale
#   label (str)


def validate_layer(value: Any, handler: Any) -> BaseLayer2D:
    """Validate that the provided value is a valid BaseLayer2D instance or a dictionary that can be deserialized into one."""
    # 0a. If it's already a BaseLayer2D instance (or subclass), return it directly
    if isinstance(value, BaseLayer2D) and type(value) is not BaseLayer2D:
        return value

    # 0b. If neoscope have been reloaded and value uses a previous version of BaseLayer2D ...
    layer_type = getattr(value, "layer_type", None)
    if isinstance(layer_type, str) and layer_type in BaseLayer2D._layer_types_registry:
        target_cls = BaseLayer2D._layer_types_registry[layer_type]
        if type(value) is not target_cls:
            # ... re-instantiate properly with the new class without copying the large arrays
            data = {field: getattr(value, field) for field in type(value).model_fields}
            return target_cls.reconstruct_from(**data)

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

        # On délègue la validation à la sous-classe spécifique (ex: ColorMapLayer)
        return target_cls.model_validate(value)

    # 2. Otherwise we delegate to the default handler, which will raise an error if the value is not valid
    return handler(value)


# On crée un type réutilisable combinant validation dynamique et sérialisation complète
Layer2D = Annotated[SerializeAsAny[BaseLayer2D], WrapValidator(validate_layer)]
