from __future__ import annotations

from collections.abc import Sequence
from typing import Any, overload

import pydantic
from pydantic import Field

from .base import BaseWidgetModel
from .layers2d.layer2d_base import BaseLayer2D, _LayerContainerMixin
from .view2d import View2D


class LayerTarget(pydantic.BaseModel, frozen=True):
    widget_id: str
    layer_path: str


type LayerInspectable = BaseLayer2D | Sequence[BaseLayer2D] | _LayerContainerMixin


def _resolve_layer_targets(
    layers: LayerInspectable,
    *,
    allow_empty: bool = False,
) -> list[LayerTarget]:
    """Resolve a layer, a sequence of layers, or a container (`View2D` / `GroupLayer`) into `LayerTarget`s."""
    if isinstance(layers, BaseLayer2D):
        layer_list: list[BaseLayer2D] = [layers]
    elif isinstance(layers, _LayerContainerMixin):
        layer_list = list(layers.layers.values())
    else:
        layer_list = list(layers)

    if not layer_list and not allow_empty:
        raise ValueError("At least one layer is required.")

    resolved: dict[LayerTarget, None] = {}
    for layer in layer_list:
        view = layer._nearest_widget_parent()
        if not isinstance(view, View2D) or not layer._name.startswith("layers."):
            raise ValueError("Every layer must be attached to a View2D instance (e.g. `view['av']`).")
        rel_path = layer._path_relative_to(view)
        resolved[LayerTarget(widget_id=view.widget_id, layer_path=rel_path)] = None

    return list(resolved.keys())


class LayerOpacitySlider(BaseWidgetModel, widget="LayerOpacitySlider"):
    """Slider widget controlling opacity and visibility for one or multiple 2D layers simultaneously."""

    targets: list[LayerTarget] = Field(default_factory=list)

    label: str = ""
    """Optional label for the slider displayed between the visibility toggle button and the slider."""

    show_percentage: bool = True
    """Whether to show the opacity percentage next to the slider. Defaults to True."""

    # TODO: Simplifier les overload: ne plus distinguer layer et targets?
    @overload
    def __init__(
        self, layers: BaseLayer2D | Sequence[BaseLayer2D], /, *, label: str | None = None, show_percentage: bool = True
    ) -> None: ...
    @overload
    def __init__(
        self, *, targets: Sequence[LayerTarget | dict[str, str]] = (), label: str = "", show_percentage: bool = True
    ) -> None: ...
    def __init__(
        self,
        layers: BaseLayer2D | Sequence[BaseLayer2D] | None = None,
        *,
        label: str | None = None,
        show_percentage: bool = True,
        **kwargs: Any,
    ) -> None:
        if layers is not None:
            resolved = _resolve_layer_targets(layers, allow_empty=False)
            default_label = resolved[0].layer_path.rsplit(".", 1)[-1]
            kwargs.setdefault("targets", resolved)
            kwargs.setdefault("show_percentage", show_percentage)
            kwargs.setdefault("label", label if label is not None else default_label)
        elif label is not None:
            kwargs.setdefault("label", label)

        super().__init__(**kwargs)


class LayersParamInspector(BaseWidgetModel, widget="LayersParamInspector"):
    """Interactive parameter inspector widget for one or multiple 2D layers (or an entire `View2D`)."""

    targets: list[LayerTarget] = Field(default_factory=list)

    hidden_parameters: list[str] = Field(default_factory=list)

    # TODO: Même remarque: simplifier les overload: ne plus distinguer layer et targets?
    @overload
    def __init__(self, layers: LayerInspectable, /) -> None: ...
    @overload
    def __init__(
        self, *, targets: Sequence[LayerTarget | dict[str, str]] = (), hidden_parameters: list[str] | None = None
    ) -> None: ...
    def __init__(
        self,
        layers: LayerInspectable | None = None,
        hidden_parameters: list[str] | None = None,
        **kwargs: Any,
    ) -> None:
        if hidden_parameters is not None:
            kwargs.setdefault("hidden_parameters", hidden_parameters)
        if layers is not None:
            kwargs.setdefault("targets", _resolve_layer_targets(layers, allow_empty=True))

        super().__init__(**kwargs)

    def inspect(self, layers: LayerInspectable) -> None:
        """Update the inspected layers dynamically."""
        new_targets = _resolve_layer_targets(layers, allow_empty=True)
        self.targets = new_targets
        if self.selected_index >= len(new_targets):
            self.selected_index = 0
