from __future__ import annotations

from collections.abc import Sequence
from typing import Any, overload

import pydantic

from .base import BaseWidgetModel
from .layers2d.layer2d_base import BaseLayer2D
from .view2d import View2D


class LayerTarget(pydantic.BaseModel):
    widget_id: str
    layer_path: str


class LayerOpacitySlider(BaseWidgetModel, widget="LayerOpacitySlider"):
    """Slider widget controlling opacity and visibility for one or multiple 2D layers simultaneously."""

    targets: list[LayerTarget] = pydantic.Field(default_factory=list)

    label: str = ""
    """ Optional label for the slider displayed between the visibility toggle button and the slider."""

    show_percentage: bool = True
    """ Whether to show the opacity percentage next to the slider. Defaults to True."""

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
            layer_list = [layers] if isinstance(layers, BaseLayer2D) else list(layers)
            if not layer_list:
                raise ValueError("LayerOpacitySlider requires at least one layer.")

            resolved: list[LayerTarget] = []
            for layer in layer_list:
                view = layer._nearest_widget_parent()
                if not isinstance(view, View2D) or not layer._name.startswith("layers."):
                    raise ValueError("Every layer must be attached to a View2D instance (e.g. `view['av']`).")
                rel_path = layer._path_relative_to(view)
                resolved.append(LayerTarget(widget_id=view.widget_id, layer_path=rel_path))

            default_label = resolved[0].layer_path.rsplit(".", 1)[-1]
            kwargs.setdefault("targets", resolved)
            kwargs.setdefault("show_percentage", show_percentage)
            kwargs.setdefault("label", label if label is not None else default_label)
        elif label is not None:
            kwargs.setdefault("label", label)

        super().__init__(**kwargs)
