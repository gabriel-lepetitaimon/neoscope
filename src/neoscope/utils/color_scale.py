from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Self

from glakit.color import RGBA, ColorLike, colormap
from pydantic import GetCoreSchemaHandler
from pydantic_core import CoreSchema


class DiscreteColorScale:
    """Discrete color scale with explicit item mapping and sequential palette fallback."""

    mapping: dict[Any, RGBA]
    """ Explicit mapping of items to colors. """

    palette: list[RGBA]
    """ Sequential palette of colors to assign to unmapped items. """

    def __init__(
        self,
        palette: Sequence[ColorLike] | ColorLike | None = None,
        mapping: Mapping[Any, ColorLike] | None = None,
    ) -> None:
        self.palette: list[RGBA] = []
        self.mapping: dict[Any, RGBA] = {}
        self._assigned: dict[Any, RGBA] = {}

        if palette is not None:
            single_color = self.as_single_color(palette)
            if single_color is not None:
                self.palette = [single_color]
            elif isinstance(palette, Sequence) and not isinstance(palette, (str, bytes)):
                self.palette = [RGBA.as_color(c, copy=True) for c in palette]  # type: ignore
            else:
                raise TypeError(f"Invalid palette format: {palette!r}")

        if mapping is not None:
            if not isinstance(mapping, Mapping):
                raise TypeError(f"Mapping must be a dictionary, got: {type(mapping).__name__}")
            self.mapping = {k: RGBA.as_color(v, copy=True) for k, v in mapping.items()}

    @staticmethod
    def as_single_color(value: Any) -> RGBA | None:
        """Attempt to parse value as a single RGBA color. Return None if it is a list or non-color collection."""
        # A list is always treated as a palette, never as a single color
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
            return cls(palette=[value], mapping={})

        # 3. Tuple/list of 2 elements (palette, mapping)
        # Supports both dict ({1: "black"}) and JSON-decoded entries ([[1, "black"]])
        if isinstance(value, (tuple, list)) and len(value) == 2:
            palette_part, mapping_part = value
            if isinstance(mapping_part, Mapping):
                return cls(palette=palette_part, mapping=mapping_part)
            if (
                isinstance(mapping_part, Sequence)
                and not isinstance(mapping_part, (str, bytes))
                and all(isinstance(item, (tuple, list)) and len(item) == 2 for item in mapping_part)
            ):
                return cls(palette=palette_part, mapping=dict(mapping_part))

        # 4. Sequence of colors -> e.g., ["red", "blue"]
        if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
            return cls(palette=value, mapping={})

        raise ValueError(f"Cannot convert {value!r} to {cls.__name__}")

    @classmethod
    def from_colormap(cls, cmap: Any) -> Self:
        """Create a DiscreteColorScale from a colormap object (e.g., matplotlib colormap)."""
        try:
            return cls(palette=colormap(cmap), mapping={})
        except Exception as e:
            raise ValueError(f"Cannot convert {cmap!r} to {cls.__name__}") from e

    @classmethod
    def default(cls) -> Self:
        """Return a default DiscreteColorScale with a predefined palette."""
        return cls(palette=colormap(), mapping={})

    def __getitem__(self, key: Any) -> RGBA:
        """Return the mapped color, or assign and cache the next color from the palette."""
        if key in self.mapping:
            return self.mapping[key]

        if key in self._assigned:
            return self._assigned[key]

        if not self.palette:
            raise KeyError(f"Key {key!r} not found in mapping and fallback palette is empty.")

        next_idx = len(self._assigned) % len(self.palette)
        color = self.palette[next_idx]
        self._assigned[key] = color
        return color

    def __setitem__(self, key: Any, value: ColorLike) -> None:
        """Set or update an explicit mapping entry and remove it from auto-assigned cache if present."""
        self.mapping[key] = RGBA.as_color(value, copy=True)
        self._assigned.pop(key, None)

    def reset_assigned(self) -> None:
        """Clear the cache of auto-assigned palette colors."""
        self._assigned.clear()

    def __repr__(self) -> str:
        return f"{type(self).__name__}(palette={self.palette!r}, mapping={self.mapping!r})"

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, DiscreteColorScale):
            return False
        return self.palette == other.palette and self.mapping == other.mapping

    ###############################
    ##   Pydantic integration    ##
    @classmethod
    def __get_pydantic_core_schema__(cls, source_type: Any, handler: GetCoreSchemaHandler) -> CoreSchema:
        from pydantic_core import core_schema

        rgba_schema = handler.generate_schema(RGBA)
        entry_schema = core_schema.tuple_schema([core_schema.any_schema(), rgba_schema])
        export_schema = core_schema.tuple_schema(
            [
                core_schema.list_schema(rgba_schema),
                core_schema.list_schema(entry_schema),
            ]
        )

        def validate(value: Any) -> Self:
            if isinstance(value, cls):
                return value
            try:
                return cls.parse(value)
            except TypeError as e:
                raise ValueError(str(e)) from e

        return core_schema.json_or_python_schema(
            json_schema=core_schema.no_info_after_validator_function(validate, export_schema),
            python_schema=core_schema.no_info_plain_validator_function(validate),
            serialization=core_schema.plain_serializer_function_ser_schema(
                lambda scale: (scale.palette, list(scale.mapping.items())),
                return_schema=export_schema,
            ),
        )
