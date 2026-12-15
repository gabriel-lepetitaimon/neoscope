from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Any, ClassVar, Literal, overload

from pydantic import Field, SerializeAsAny, WrapValidator

from glakit.geometry import Point, Rect, RectLike
from glakit.transform import AffineTransform, AffineTransformLike
from glakit.typing import DefaultKey, TypedKey

from ..base import BaseModel
from ..base.fields import AbsRelPointField, Coerced

type TransformMatrix = tuple[tuple[float, float, float], tuple[float, float, float]]
# fmt: off
type BlendMode = Literal[
    "normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light",
    "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity"
]
# fmt: on


class BaseLayer2D(BaseModel):
    _layer_types_registry: ClassVar[dict[str, type[BaseLayer2D]]] = {}

    def __init_subclass__(cls, *, layer_type: str, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        # 1. Dynamically inject the appropriate Literal annotation for the field layer_type
        cls.__annotations__["layer_type"] = Literal[layer_type]  # type: ignore
        cls.layer_type = layer_type

        # 2. Register the subclass in the registry
        BaseLayer2D._layer_types_registry[layer_type] = cls

    _parameters = ("blend_mode", "opacity", "visibility", "z_index")

    # TODO: mark blend_mode, opacity and visibility as LayerParameter
    blend_mode: BlendMode = Field(default="normal")
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)

    transform: Coerced[AffineTransform | Rect, AffineTransformLike | RectLike] = Field(
        default_factory=AffineTransform.identity
    )  # pyright: ignore[reportAssignmentType]

    transform_origin: AbsRelPointField = (Point(0, 0), "abs")  # pyright: ignore[reportAssignmentType]
    visibility: bool = True
    z_index: int | None = None

    def _repr_mimebundle_(self, **kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]] | dict[str, Any] | None:
        from ..view2d import View2D

        view = View2D()
        view["main"] = self
        return view._repr_mimebundle_(**kwargs)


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


#################################################################################
## GroupLayer and _LayerContainerMixin
#################################################################################
type LayerKey[L: BaseLayer2D] = TypedKey[str, L]


class _LayerContainerMixin:
    """Shared nested path indexing (`'group.sublayer'`) for View2D and GroupLayer."""

    layers: dict[str, BaseLayer2D]

    def _resolve_layer_parent(
        self, key: str | TypedKey[str, Any], *, create_parent: bool = False
    ) -> tuple[_LayerContainerMixin, str]:
        raw_key = key.key if isinstance(key, TypedKey) else key
        if "." not in raw_key:
            return self, raw_key
        head, tail = raw_key.split(".", 1)
        if head in self.layers:
            child = self.layers[head]
        elif create_parent:
            child = self.add_layer(head, GroupLayer())
        else:
            raise KeyError(f"Layer '{head}' not found.")
        if not isinstance(child, _LayerContainerMixin):
            raise TypeError(f"Layer '{head}' ({type(child).__name__}) is not a GroupLayer and cannot contain '{tail}'.")
        return child._resolve_layer_parent(tail, create_parent=create_parent)

    def add_layer[L: BaseLayer2D](self, name: str | TypedKey[str, L], layer: L) -> L:
        if isinstance(name, TypedKey):
            layer = name.validate(layer)
        target, leaf = self._resolve_layer_parent(name, create_parent=True)
        if layer.z_index is None:
            existing_z = [lyr.z_index for lyr in target.layers.values() if lyr.z_index is not None]
            layer.z_index = max(existing_z) + 1 if existing_z else 0
        target.layers[leaf] = layer
        return layer

    def __setitem__[L: BaseLayer2D](self, key: str | TypedKey[str, L], value: L) -> None:
        self.add_layer(key, value)

    @overload
    def __getitem__[L: BaseLayer2D](self, key: TypedKey[str, L]) -> L: ...
    @overload
    def __getitem__(self, key: str) -> BaseLayer2D: ...
    def __getitem__(self, key: str | TypedKey[str, Any]) -> BaseLayer2D:
        target, leaf = self._resolve_layer_parent(key, create_parent=isinstance(key, DefaultKey))
        if isinstance(key, DefaultKey) and leaf not in target.layers:
            return target.add_layer(leaf, key.get_default())
        layer = target.layers[leaf]
        return key.validate(layer) if isinstance(key, TypedKey) else layer

    def __delitem__(self, key: str | TypedKey[str, Any]) -> None:
        target, leaf = self._resolve_layer_parent(key)
        del target.layers[leaf]

    def __contains__(self, key: object) -> bool:
        if not isinstance(key, (str, TypedKey)):
            return False
        try:
            target, leaf = self._resolve_layer_parent(key)
        except (KeyError, TypeError):
            return False
        return leaf in target.layers


class GroupLayer(_LayerContainerMixin, BaseLayer2D, layer_type="Group"):
    layers: dict[str, Layer2D] = Field(default_factory=dict)

    def __init__(
        self,
        *,
        layers: Mapping[str, Layer2D] | None = None,
        blend_mode: BlendMode = "normal",
        opacity: float = 1.0,
        transform: AffineTransform | Rect | None = None,
        transform_origin: Any = (Point(0, 0), "abs"),
        visibility: bool = True,
        z_index: int | None = None,
        **extra_layers: Layer2D,
    ) -> None:
        super().__init__(
            blend_mode=blend_mode,
            opacity=opacity,
            transform=transform if transform is not None else AffineTransform.identity(),
            transform_origin=transform_origin,
            visibility=visibility,
            z_index=z_index,
        )
        all_layers = {**(layers or {}), **extra_layers}
        for name, layer in all_layers.items():
            self.add_layer(name, layer)
