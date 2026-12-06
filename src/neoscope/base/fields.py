import re
from typing import TYPE_CHECKING, Annotated, Any, Literal

import numpy as np
from pydantic import BeforeValidator, PlainSerializer, PlainValidator, WithJsonSchema

from glakit.geometry import Point, PointLike, as_point
from glakit.typing import IntPairArray as _IntPairArray
from glakit.typing import as_int_pairs


def _serialize_int_array(v: np.ndarray):
    return np.asarray(v, dtype=int).tolist()


def array_json_schema(shape: tuple[int | None, ...], type: Literal["integer", "number", "boolean"]):
    """Generate a JSON schema for a numpy array with the specified shape and type."""
    schema = {"type": "array"}
    current_level: dict[str, Any] = schema
    for dim in shape:
        if dim is not None:
            current_level["minItems"] = dim
            current_level["maxItems"] = dim
        current_level["items"] = {"type": "array"} if dim is not None else {"type": type}
        current_level = current_level["items"]
    current_level["type"] = type
    return schema


IntPairArray = Annotated[
    _IntPairArray,
    PlainValidator(as_int_pairs),
    PlainSerializer(_serialize_int_array, return_type=list[list[int]]),
    WithJsonSchema(array_json_schema((None, 2), "integer")),
]


##############################################################################
# === ABS REL POINT ===
##############################################################################
_PERCENT_PAIR_RE = re.compile(r"^\s*([+-]?\d+(?:\.\d+)?)\s*%\s*,\s*([+-]?\d+(?:\.\d+)?)\s*%\s*$")


def _parse_abs_rel_point(value: Any) -> tuple[Point, Literal["abs", "rel"]]:
    if isinstance(value, str):
        s = value.strip().lower()
        if s == "center":
            return (Point(0.5, 0.5), "rel")
        if (m := _PERCENT_PAIR_RE.match(s)) is not None:
            return (Point(float(m.group(1)) / 100.0, float(m.group(2)) / 100.0), "rel")
        raise ValueError(f"Invalid transform_origin string: {value!r}. Expected 'center' or '{{y}}%, {{x}}%'.")

    if (
        isinstance(value, (tuple, list))
        and len(value) == 2
        and isinstance(value[1], str)
        and value[1] in ("abs", "rel")
    ):
        return (as_point(value[0]), value[1])  # type: ignore[return-value]

    return (as_point(value), "abs")


if TYPE_CHECKING:
    type AbsRelPoint = tuple[PointLike, Literal["abs", "rel"]] | PointLike | Literal["center"] | str
else:
    type AbsRelPoint = Annotated[tuple[Point, Literal["abs", "rel"]], BeforeValidator(_parse_abs_rel_point)]
