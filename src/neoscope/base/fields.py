from typing import Annotated, Any, Literal

import numpy as np
from pydantic import PlainSerializer, PlainValidator, WithJsonSchema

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
