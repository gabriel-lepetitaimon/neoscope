import re
from typing import TYPE_CHECKING, Annotated, Any, Literal, Self, overload

import numpy as np
from pydantic import BeforeValidator, PlainSerializer, PlainValidator, WithJsonSchema

from glakit.bezier import BSpline, BSplineLike
from glakit.geometry import (
    IntPoint,
    IntPointArray,
    IntPointArrayLike,
    IntPointLike,
    IntRect,
    IntRectLike,
    Point,
    PointArray,
    PointArrayLike,
    PointLike,
    Rect,
    RectLike,
    as_point,
)
from glakit.transform import AffineTransform
from glakit.typing import IntPairArray, IntPairArrayLike, as_int_pairs

if TYPE_CHECKING:

    class Coerced[T, LikeT]:
        """Type-checking descriptor for Pydantic fields validated with `validate_assignment=True`.

        By default (PEP 681), static type checkers (e.g., Pylance/Pyright) only widen
        field types via validator annotations in `__init__`, while still enforcing the
        strict output type `T` on attribute assignment (`obj.x = ...`).

        At static type-checking time (`TYPE_CHECKING = True`), `Coerced[T, LikeT]` acts
        as a descriptor that accepts `LikeT` on initialization **and** assignment while
        exposing strictly `T` on read. At runtime (`TYPE_CHECKING = False`), it resolves
        to plain `T` so Pydantic handles validation and serialization natively.

        Usage
        -----
        - Non-nullable fields: use `pos: Coerced[Point, PointLike]` (or a pre-defined `*Field` alias):
            `pos: PointField`
        - Nullable fields: use `OptionalCoerced[T, LikeT]` instead of `Coerced[T, LikeT] | None`
          so `None` remains assignable both at class definition and on instances:
            `curve: OptionalCoerced[list[IntPointArray], Sequence[IntPointArrayLike]] = None`
        - Top-level only: always annotate the model attribute directly; never nest inside
          containers such as `list[PointField]`.
        """

        @overload
        def __get__(self, instance: None, owner: Any) -> Self: ...
        @overload
        def __get__(self, instance: Any, owner: Any) -> T: ...
        def __get__(self, instance: Any, owner: Any) -> Any: ...
        def __set__(self, instance: Any, value: LikeT) -> None: ...

    class OptionalCoerced[T, LikeT](Coerced[T | None, LikeT | None]):
        """Type-checking descriptor for nullable Pydantic fields defaulting to `None` (use with `= Field(default=None)`)."""

else:
    type Coerced[T, LikeT] = T
    type OptionalCoerced[T, LikeT] = T | None


##############################################################################
# === Int Pair Array ===
##############################################################################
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


_IntPairArrayField = Annotated[
    IntPairArray,
    PlainValidator(as_int_pairs),
    PlainSerializer(_serialize_int_array, return_type=list[list[int]]),
    WithJsonSchema(array_json_schema((None, 2), "integer")),
]
type IntPairArrayField = Coerced[_IntPairArrayField, IntPairArrayLike]


##############################################################################
# === ABS REL POINT ===
##############################################################################
_PERCENT_PAIR_RE = re.compile(r"^\s*([+-]?\d+(?:\.\d+)?)\s*%\s*,\s*([+-]?\d+(?:\.\d+)?)\s*%\s*$")

type AbsRelPointInput = tuple[PointLike, Literal["abs", "rel"]] | PointLike | Literal["center"] | str


def _parse_abs_rel_point(value: AbsRelPointInput) -> tuple[Point, Literal["abs", "rel"]]:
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

    return (as_point(value), "abs")  # type: ignore[arg-type]


_AbsRelPointField = Annotated[tuple[Point, Literal["abs", "rel"]], BeforeValidator(_parse_abs_rel_point)]
type AbsRelPointField = Coerced[_AbsRelPointField, AbsRelPointInput]

##############################################################################
# === GEOMETRY & BEZIER FIELDS ===
##############################################################################
type PointField = Coerced[Point, PointLike]
type IntPointField = Coerced[IntPoint, IntPointLike]
type PointArrayField = Coerced[PointArray, PointArrayLike]
type IntPointArrayField = Coerced[IntPointArray, IntPointArrayLike]
type RectField = Coerced[Rect, RectLike]
type IntRectField = Coerced[IntRect, IntRectLike]
type BSplineField = Coerced[BSpline, BSplineLike]
type AffineTransformField = Coerced[AffineTransform, AffineTransform | str]
