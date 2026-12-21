from __future__ import annotations

import base64
import os
import re
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Literal, overload

import numpy as np
from pydantic import PlainSerializer, PlainValidator, WithJsonSchema
from pydantic_core import PydanticSerializationError

from glakit.color import RGB, ColorLike
from neoscope.base.fields import Coerced
from neoscope.base.resources import CachedResource

if TYPE_CHECKING:
    import PIL.Image


def load_image_from_url(url: str | Path):
    from .safe_import import cv2

    if isinstance(url, Path):
        url = str(url)
    if re.match(r"^https?://", url):
        from urllib.request import urlopen

        resp = urlopen(url)
        img = np.asarray(bytearray(resp.read()), dtype=np.uint8)
        img = cv2.imdecode(img, -1)
        if img is None:
            raise ValueError(f"Invalid image url: {url}.")
    elif re.match(r"^data:image/(png|jpeg|jpg);base64,", url):
        encoded = url.split(",", 1)[1]
        img = np.asarray(bytearray(base64.b64decode(encoded)), dtype=np.uint8)
        img = cv2.imdecode(img, -1)
        if img is None:
            raise ValueError(f"Invalid image data url: {url}.")
    elif os.path.exists(url):
        img = cv2.imread(url)
        if img is None:
            raise ValueError(f"Invalid image file: {url}.") from None
    else:
        raise ValueError(f"No file was found at: {url}.")

    if img.ndim == 3:
        img = img[:, :, ::-1]
    return img


@overload
def encode_image_to_base64(img: np.ndarray, ext: str = "jpg", *, format: Literal["bytes"]) -> bytes: ...
@overload
def encode_image_to_base64(img: np.ndarray, ext: str = "jpg", *, format: Literal["url", "neoscope"] = "url") -> str: ...
def encode_image_to_base64(
    img: np.ndarray, ext: str = "jpg", *, format: Literal["bytes", "url", "neoscope"] = "url"
) -> str | bytes:
    from .safe_import import cv2

    if img.dtype == np.float32:
        img = (np.clip(img, 0.0, 1.0) * 255.0).round().astype(np.uint8)

    if img.ndim == 3:
        if img.shape[-1] == 4:
            img = np.concatenate([img[:, :, 2::-1], img[:, :, 3:4]], axis=-1)
        elif img.shape[-1] == 3:
            img = img[:, :, ::-1]

    _, buffer = cv2.imencode("." + ext, img)
    if buffer is None:
        raise ValueError("Failed to encode image to base64.")
    match format:
        case "bytes":
            return base64.b64encode(buffer)
        case "url":
            return "data:image/" + ext + ";base64," + base64.b64encode(buffer).decode("ascii")
        case "neoscope":
            return f"{img.shape[0]},{img.shape[1]},{ext}|" + base64.b64encode(buffer).decode("ascii")
        case _:
            raise ValueError(f"Invalid format: {format}. Choose from 'bytes' or 'url'.")


def checkerboard(
    shape: tuple[int, int],
    square_size: tuple[int, int] = (10, 10),
    color1: ColorLike = "white",
    color2: ColorLike = "black",
) -> np.ndarray:
    """Create a checkerboard image.

    Parameters
    ----------
        shape : tuple[int, int]
            Shape of the image (height, width).

        square_size : tuple[int, int]
            Size of the each individual square (height, width).

        color1 : str
            Color of the first square.

        color2 : str
            Color of the second square.

    """
    shape_ = shape + (3,)
    tile12 = np.concatenate(
        [
            np.full(square_size + (3,), RGB(color1), dtype=np.uint8),
            np.full(square_size + (3,), RGB(color2), dtype=np.uint8),
        ],
        axis=1,
    )
    tile = np.concatenate([tile12, tile12[:, ::-1]], axis=0)

    img = np.tile(tile, [shape_[0] // (2 * square_size[0]) + 1, shape_[1] // 2 * (square_size[1]) + 1, 1])
    return img[: shape_[0], : shape_[1]]


##############################################################################
# === ImageField ===
##############################################################################
type ImageLike = str | Path | np.ndarray | "PIL.Image.Image"


def _is_pil_image(obj: object) -> bool:
    pil_image_mod = sys.modules.get("PIL.Image")
    return pil_image_mod is not None and isinstance(obj, pil_image_mod.Image)


def _validate_image_field(obj: ImageLike) -> np.ndarray:
    """Validate that the object is an image-like object (path/URL, PIL Image, HWC/CHW/2D ndarray)."""
    if isinstance(obj, (str, Path)):
        try:
            return load_image_from_url(obj)
        except Exception as e:
            raise PydanticSerializationError(f"Failed to load image: {e}") from e

    if _is_pil_image(obj):
        obj = np.asarray(obj)

    if isinstance(obj, np.ndarray):
        if obj.ndim == 3 and obj.shape[0] in (1, 3, 4) and obj.shape[-1] not in (1, 3, 4):
            obj = np.transpose(obj, (1, 2, 0))

        if obj.ndim not in (2, 3):
            raise ValueError("Array must be 2D or 3D.")
        if obj.ndim == 3 and obj.shape[-1] not in (1, 3, 4):
            raise ValueError(f"Invalid channel count: {obj.shape[-1]}. Expected 1, 3, or 4.")
        if obj.dtype not in (np.uint8, np.float32):
            raise ValueError("Array must be of type uint8 or float32.")
        return obj

    raise TypeError("The provided object is not an image-like object.")


def _serialize_image_field(image: _Image) -> str:
    """Serialize an image-like object to a base64 string.

    Parameters
    ----------
        obj : np.ndarray
            Numpy array to serialize.

    Returns
    -------
        str
            The serialized base64 string.
    """
    if isinstance(image, (str, Path)):
        try:
            image = load_image_from_url(image)
        except Exception as e:
            raise PydanticSerializationError(f"Failed to load image: {e}") from e
    if isinstance(image, np.ndarray):
        ext = "png" if (image.ndim == 3 and image.shape[-1] == 4) or image.ndim == 2 else "jpg"
        try:
            return encode_image_to_base64(image, ext=ext, format="neoscope")
        except Exception as e:
            raise PydanticSerializationError(f"Failed to encode image to base64: {e}") from e
    raise PydanticSerializationError(f"Invalid image type: {type(image)}. Must be str, Path, or np.ndarray.")


_Image = Annotated[
    np.ndarray,
    PlainValidator(_validate_image_field, json_schema_input_type=str),
    PlainSerializer(_serialize_image_field, return_type=str),
    WithJsonSchema({"type": "string", "format": "data-url"}),
]
if TYPE_CHECKING:
    type CachedImageField = Coerced[CachedResource[_Image], CachedResource[ImageLike]]
    type ImageField = Coerced[_Image, ImageLike]
else:
    CachedImageField = CachedResource[_Image]
    ImageField = _Image


##############################################################################
# === UIntMapField ===
##############################################################################
type UIntMapLike = np.ndarray[tuple[int, int], np.dtype[np.integer]] | np.ndarray[tuple[int, int], np.dtype[np.bool_]]


def _validate_uint_map_field(obj: UIntMapLike) -> np.ndarray[tuple[int, int], np.dtype[np.uint32]]:
    """Validate that the object is an integer map-like object.

    Parameters
    ----------
        obj : object
            Object to validate.

    Returns
    -------
        np.ndarray
            The validated integer map.

    Raises
    ------
        ValueError
            If the object is not an integer map-like object.
    """
    if isinstance(obj, np.ndarray):
        if obj.ndim != 2:
            raise ValueError("Array must be 2D.")
        if np.issubdtype(obj.dtype, np.bool_):
            return obj.astype(np.uint32)

        if not np.issubdtype(obj.dtype, np.integer):
            raise ValueError("Array must be of integer type.")
        if np.issubdtype(obj.dtype, np.signedinteger) and np.any(obj < 0):
            raise ValueError("Array must be of unsigned integer type.")
        return obj.astype(np.uint32)

    raise TypeError("The provided object is not an integer map-like object.")


def _serialize_uint_map_field(map: _UIntMap) -> str:
    """Serialize an integer map-like object to a base64 string.

    Parameters
    ----------
        obj : np.ndarray
            Numpy array to serialize.

    Returns
    -------
        list
            The serialized list.
    """
    MAX_ENCODABLE_LABEL = 0xFFFFFF  # 16 777 215 (2^24 - 1)

    if map.size == 0:
        return "0|0,0,|"  # Return a default value for empty maps

    if (min_val := int(map.min())) < 0:
        raise ValueError(f"Label map cannot contain negative values (found {min_val}).")
    if (max_val := int(map.max())) > MAX_ENCODABLE_LABEL:
        raise ValueError(f"Label ID {max_val} exceeds the maximum encodable value of {MAX_ENCODABLE_LABEL} (2^24 - 1).")

    blue = ((map >> 16) & 0xFF).astype(np.uint8)
    green = ((map >> 8) & 0xFF).astype(np.uint8)
    red = (map & 0xFF).astype(np.uint8)
    rgb_map = np.stack((red, green, blue), axis=-1)

    return f"{max_val:d}|" + encode_image_to_base64(rgb_map, ext="png", format="neoscope")


_UIntMap = Annotated[
    np.ndarray[tuple[int, int], np.dtype[np.uint32]],
    PlainValidator(_validate_uint_map_field, json_schema_input_type=str),
    PlainSerializer(_serialize_uint_map_field, return_type=str),
    WithJsonSchema({"type": "string", "format": "data-url"}),
]
if TYPE_CHECKING:
    type CachedUIntMapField = Coerced[CachedResource[_UIntMap], CachedResource[UIntMapLike]]
    type UIntMapField = Coerced[_UIntMap, UIntMapLike]
else:
    CachedUIntMapField = CachedResource[_UIntMap]
    UIntMapField = _UIntMap
