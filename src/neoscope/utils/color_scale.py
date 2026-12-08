from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Annotated, Any, Self, overload

from pydantic import BeforeValidator, Field, PrivateAttr, model_serializer, model_validator

from glakit.color import RGBA, ColorLike, colormap
from neoscope.base import BaseModel
from neoscope.base.fields import Coerced

type ColorMapEntry = tuple[str, dict[Any, RGBA]]
type ColorMapInput = Mapping[Any, ColorLike]


def _normalize_mapping(mapping: Mapping[Any, ColorLike]) -> dict[Any, RGBA]:
    if not isinstance(mapping, Mapping):
        raise TypeError(f"Mapping must be a dictionary, got: {type(mapping).__name__}")
    return {k: RGBA.as_color(v, copy=True) for k, v in mapping.items()}


def _normalize_mappings_stack(
    mappings: Mapping[Any, ColorLike]
    | Sequence[tuple[str, Mapping[Any, ColorLike] | Sequence[tuple[Any, ColorLike]]]]
    | None,
) -> list[ColorMapEntry]:
    if mappings is None:
        return []
    if isinstance(mappings, Mapping):
        return [("default", _normalize_mapping(mappings))] if mappings else []
    if isinstance(mappings, Sequence) and not isinstance(mappings, (str, bytes)):
        stack: list[ColorMapEntry] = []
        for entry in mappings:
            if not (isinstance(entry, (tuple, list)) and len(entry) == 2 and isinstance(entry[0], str)):
                raise TypeError(f"Expected (name, mapping) pair, got: {entry!r}")
            name, raw_map = entry
            if isinstance(raw_map, Mapping):
                normalized = _normalize_mapping(raw_map)
            elif isinstance(raw_map, Sequence) and not isinstance(raw_map, (str, bytes)):
                normalized = _normalize_mapping(dict(raw_map))
            else:
                raise TypeError(f"Invalid mapping for layer {name!r}: {raw_map!r}")
            stack.append((name, normalized))
        return stack
    raise TypeError(f"Invalid mappings format: {mappings!r}")


def _normalize_palette(palette: Sequence[ColorLike] | ColorLike | None) -> list[RGBA]:
    if palette is None:
        return []
    single_color = DiscreteColorScale.as_single_color(palette)
    if single_color is not None:
        return [single_color]
    if isinstance(palette, Sequence) and not isinstance(palette, (str, bytes)):
        return [RGBA.as_color(c, copy=True) for c in palette]  # type: ignore
    raise TypeError(f"Invalid palette format: {palette!r}")


type DiscreteColorScaleLike = (
    DiscreteColorScale
    | ColorLike
    | Sequence[ColorLike]
    | ColorMapInput
    | tuple[
        Sequence[ColorLike] | ColorLike | None,
        ColorMapInput | Sequence[tuple[str, ColorMapInput]] | None,
    ]
)


class DiscreteColorScale(BaseModel):
    """Discrete color scale with a named stack of explicit mappings and sequential palette fallback."""

    palette: list[RGBA] = Field(default_factory=list)
    """ Sequential palette of colors to assign to unmapped items. """

    mappings: list[ColorMapEntry] = Field(default_factory=list)
    """ Ordered stack of (name, mapping) layers; later layers override earlier ones. """

    _assigned: dict[Any, RGBA] = PrivateAttr(default_factory=dict)

    @overload
    def __init__(
        self,
        palette: Sequence[ColorLike] | ColorLike | None = None,
        mapping: ColorMapInput | Sequence[tuple[str, ColorMapInput]] | None = None,
    ) -> None: ...
    @overload
    def __init__(self, **data: Any) -> None: ...
    def __init__(
        self,
        palette: Sequence[ColorLike] | ColorLike | None = None,
        mapping: ColorMapInput | Sequence[tuple[str, ColorMapInput]] | None = None,
        **data: Any,
    ) -> None:
        if palette is not None:
            data.setdefault("palette", _normalize_palette(palette))
        if mapping is not None:
            data.setdefault("mappings", _normalize_mappings_stack(mapping))
        super().__init__(**data)

    def push(self, name: str, colormap: ColorMapInput, *, on_top: bool = False) -> Self:
        """Push a named colormap onto the top of the stack (replacing any existing layer with the same name)."""
        normalized = _normalize_mapping(colormap)
        new_layer = [(name, normalized)]
        existing_id = None
        for idx, (layer_name, _) in enumerate(self.mappings):
            if layer_name == name:
                existing_id = idx
                break
        if existing_id is not None:
            before, after = self.mappings[:existing_id], self.mappings[existing_id + 1 :]
            if on_top:
                self.mappings = before + after + new_layer
            else:
                self.mappings = before + new_layer + after
        else:
            self.mappings = self.mappings + new_layer
        for k in normalized:
            self._assigned.pop(k, None)
        return self

    def pop(self, name: str | None = None) -> dict[Any, RGBA]:
        """Remove and return a named colormap layer (or the top layer if `name` is None)."""
        if not self.mappings:
            raise KeyError("Cannot pop from an empty colormap stack.")
        if name is None:
            new_stack = list(self.mappings)
            _, removed = new_stack.pop()
            self.mappings = new_stack
            return removed
        for idx in range(len(self.mappings) - 1, -1, -1):
            if self.mappings[idx][0] == name:
                new_stack = list(self.mappings)
                _, removed = new_stack.pop(idx)
                self.mappings = new_stack
                return removed
        raise KeyError(f"No colormap layer named {name!r} in DiscreteColorScale.")

    @staticmethod
    def as_single_color(value: Any) -> RGBA | None:
        if isinstance(value, list):
            return None
        try:
            return RGBA.as_color(value, copy=True)
        except (TypeError, ValueError):
            return None

    @classmethod
    def parse(cls, value: Any) -> Self:
        """Parse all supported input shorthands into a DiscreteColorScale instance."""
        if isinstance(value, cls):
            return value

        # 1. Mapping only -> e.g., {1: "red", 2: (255, 255, 125)}
        if isinstance(value, Mapping):
            return cls(palette=[], mapping=value)

        # 2. Single color -> e.g., "red", (255, 0, 0), RGB(...)
        if cls.as_single_color(value) is not None:
            return cls(palette=[value], mapping=[])

        # 3. Tuple/list of 2 elements (palette, mappings_or_mapping)
        if isinstance(value, (tuple, list)) and len(value) == 2:
            palette_part, mapping_part = value
            if isinstance(mapping_part, Mapping):
                return cls(palette=palette_part, mapping=mapping_part)
            if isinstance(mapping_part, Sequence) and not isinstance(mapping_part, (str, bytes)):
                if all(
                    isinstance(item, (tuple, list)) and len(item) == 2 and isinstance(item[0], str)
                    for item in mapping_part
                ):
                    return cls(palette=palette_part, mapping=mapping_part)
                if all(isinstance(item, (tuple, list)) and len(item) == 2 for item in mapping_part):
                    return cls(palette=palette_part, mapping=dict(mapping_part))

        # 4. Sequence of colors -> e.g., ["red", "blue"]
        if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
            return cls(palette=value, mapping=[])

        raise ValueError(f"Cannot convert {value!r} to {cls.__name__}")

    @classmethod
    def from_colormap(cls, cmap: Any) -> Self:
        try:
            return cls(palette=colormap(cmap), mapping=[])
        except Exception as e:
            raise ValueError(f"Cannot convert {cmap!r} to {cls.__name__}") from e

    @classmethod
    def default(cls) -> Self:
        return cls(palette=colormap(), mapping=[])

    def __getitem__(self, key: Any) -> RGBA:
        """Return the color from the highest-priority layer containing `key`, or assign from palette."""
        for _, layer_map in reversed(self.mappings):
            if key in layer_map:
                return layer_map[key]

        if key in self._assigned:
            return self._assigned[key]

        if not self.palette:
            raise KeyError(f"Key {key!r} not found in any colormap layer and fallback palette is empty.")

        next_idx = len(self._assigned) % len(self.palette)
        color = self.palette[next_idx]
        self._assigned[key] = color
        return color

    def __setitem__(self, key: Any, value: ColorLike) -> None:
        """Set or update an entry in the top 'default' layer (pushing it if not at the top)."""
        color = RGBA.as_color(value, copy=True)
        new_stack = list(self.mappings)
        if new_stack and new_stack[-1][0] == "default":
            new_stack[-1] = ("default", {**new_stack[-1][1], key: color})
        else:
            new_stack.append(("default", {key: color}))
        self.mappings = new_stack
        self._assigned.pop(key, None)

    def reset_assigned(self) -> None:
        self._assigned.clear()


def _coerce_discrete_color_scale(value: Any) -> DiscreteColorScale:
    if isinstance(value, DiscreteColorScale):
        return value
    return DiscreteColorScale.parse(value)


_DiscreteColorScaleAnnotated = Annotated[
    DiscreteColorScale,
    BeforeValidator(_coerce_discrete_color_scale),
]

type DiscreteColorScaleField = Coerced[_DiscreteColorScaleAnnotated, DiscreteColorScaleLike]
