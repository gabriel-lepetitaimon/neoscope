from __future__ import annotations

import os
import sys
import warnings
import weakref
from collections.abc import Callable
from typing import Any

import pydantic

from .base_model import is_deleted
from .base_widget_model import BaseWidgetModel
from .resources import RSC_PREFIX, ResourceManager

_NEOSCOPE_HTTP_ENV = "NEOSCOPE_HTTP_RESOURCES"


def _is_http_enabled() -> bool:
    return os.environ.get(_NEOSCOPE_HTTP_ENV) == "1"


_NEOSCOPE_STATE_ROOT = "_neoscope"
NEOSCOPE_RSC_PATH = "/_neoscope/resources/{key:path}"


def streamlit_component(widget_name: str) -> Callable[..., Any]:
    from ..utils.safe_import import streamlit as st

    return st.components.v2.component(  # type: ignore
        name=f"neoscope.{widget_name}",
        html='<div class="react-root neoscope-widget"></div>',
        js=f"{widget_name}-streamlit.js",
        css=f"{widget_name}-streamlit.css",
    )


def render_streamlit[MODEL: BaseWidgetModel](
    widget: MODEL | Callable[[], MODEL], key: Any = None, *, reset_callbacks: bool = True
) -> MODEL:
    """Render a persistent Neoscope widget in Streamlit.

    `widget` defines the initial model state on first mount. Subsequent reruns return
    the persistent model instance stored in `st.session_state`, updated by frontend
    interactions and Streamlit event callbacks.

    By default (`reset_callbacks=True`), event handlers registered on the returned model
    are cleared right after the component's trigger phase so re-registering them on each
    script rerun does not duplicate listeners.
    """
    from ..utils.safe_import import streamlit as st

    base_key = _resolve_widget_key(widget, key)
    comp_key = f"_neoscope_comp_{base_key}"
    registry = _get_widgets_registry()

    # Support explicit model replacement via `st.session_state[key] = NewModel(...)`
    user_session_model = st.session_state.get(key) if key is not None else None
    if isinstance(user_session_model, BaseWidgetModel):
        existing = registry.get(base_key)
        if existing is not None and user_session_model is not existing.model:
            registry[base_key] = WidgetPersistentState(model=user_session_model)

    if base_key not in registry:
        if isinstance(user_session_model, BaseWidgetModel):
            initial_model: MODEL = user_session_model
        else:
            initial_model: MODEL = widget() if callable(widget) else widget
        registry[base_key] = WidgetPersistentState(model=initial_model)
        if key is not None:
            st.session_state[key] = initial_model

    state: WidgetPersistentState[MODEL] = registry[base_key]
    persistent_model = state.model
    component = persistent_model.streamlit_component()

    # Build incremental diff payload (only changes since last render)
    patch_to_send, is_full_sync = state.consume_patch()

    def _get_trigger(attr: str) -> Any:
        comp_state = st.session_state.get(comp_key)
        if comp_state is None:
            return None
        return comp_state.get(attr) if isinstance(comp_state, dict) else getattr(comp_state, attr, None)

    # True Streamlit callbacks executed BEFORE the rest of the script reruns
    def _handle_frontend_patch() -> None:
        patch = _get_trigger("patch")
        if isinstance(patch, dict):
            for field_path, new_value in patch.items():
                persistent_model.on_frontend_change(field_path, new_value)

    def _handle_frontend_event() -> None:
        _handle_frontend_patch()
        ev = _get_trigger("event")
        if not isinstance(ev, dict) or "type" not in ev:
            return
        seq = ev.get("seq")
        if seq is not None and seq == state.last_event_seq:
            return
        state.last_event_seq = seq
        persistent_model._dispatch_event(
            ev["type"],
            args=ev.get("args", ()),
            kwargs=ev.get("kwargs", {}),
        )

    def _handle_sync_full() -> None:
        state.request_full_sync()

    payload: dict[str, Any] = {"_version": state.version}
    if patch_to_send:
        payload["_patch"] = patch_to_send
    if is_full_sync:
        payload["_full"] = True
    if commands := persistent_model.drain_pending_commands():
        payload["_commands"] = commands
    if preloads := state.consume_preloads():
        payload["_preloads"] = preloads

    component(
        key=comp_key,
        data=payload,
        on_patch_change=_handle_frontend_patch,
        on_event_change=_handle_frontend_event,
        on_syncFull_change=_handle_sync_full,
    )

    if reset_callbacks:
        persistent_model._clear_event_handlers()
    return persistent_model


def neoscope_routes() -> list[Any]:
    """Return Starlette routes to serve Neoscope binary resources directly over HTTP via `st.App`."""
    import asyncio

    from starlette.requests import Request
    from starlette.responses import Response
    from starlette.routing import Route

    os.environ[_NEOSCOPE_HTTP_ENV] = "1"

    async def serve_resource(request: Request) -> Response:
        key = request.path_params.get("key", "")
        if not key.startswith(RSC_PREFIX):
            return Response(status_code=400, content=b"Invalid resource key")

        entry = await asyncio.to_thread(ResourceManager.get().materialize_resource, key)
        if entry is None or entry.data is None:
            return Response(status_code=404, content=b"Resource not found")

        raw_bytes = bytes(entry.data)
        return Response(
            content=raw_bytes,
            media_type="application/octet-stream",
            headers={
                "Content-Length": str(len(raw_bytes)),
                "Cache-Control": "private, max-age=3600, immutable",
            },
        )

    return [Route(NEOSCOPE_RSC_PATH, endpoint=serve_resource, methods=["GET"])]


class WidgetPersistentState[MODEL: BaseWidgetModel](pydantic.BaseModel):
    """Persistent runtime state and synchronization metadata for a Streamlit-mounted Neoscope widget.

    Stored inside `st.session_state["_neoscope"]["widgets"][base_key]` to survive script reruns
    while keeping `st.session_state` clean and organized.
    """

    model_config = pydantic.ConfigDict(arbitrary_types_allowed=True)

    model: MODEL
    """The persistent widget model instance mutated across reruns by frontend patches and Streamlit event callbacks."""

    pending_patch: dict[str, Any] = pydantic.Field(default_factory=dict)
    """Accumulated flat field updates (`{"field.path": serialized_value}`) mutated on the Python side since the last render pass."""

    is_full_sync: bool = True
    """Whether the next render payload represents a complete model snapshot (used on initial mount or when a remounted frontend requests full recovery)."""

    version: int = 1
    """Monotonically increasing counter incremented on each Python-side mutation, used by the frontend to deduplicate incoming patches."""

    last_event_seq: int | None = None
    """Sequence number of the last processed frontend event, preventing duplicate callback execution across reruns."""

    pending_preloads: list[str] = pydantic.Field(default_factory=list)
    """Resource keys queued via `model.preload(...)` to be proactively fetched by the frontend over HTTP."""

    def model_post_init(self, __context: Any) -> None:
        """Initialize full snapshot patch and attach change & preload watchers on `self.model`."""
        ctx = {"inline_resources": not _is_http_enabled()}
        if not self.pending_patch:
            self.pending_patch = self.model.model_dump(mode="json", context=ctx)

        def _on_python_change(field_path: str, value: Any) -> None:
            prefix = field_path + "."
            for k in [k for k in self.pending_patch if k.startswith(prefix)]:
                del self.pending_patch[k]

            if not is_deleted(value):
                value = self.model.serialize_field(field_path, context={"inline_resources": not _is_http_enabled()})
            self.pending_patch[field_path] = value
            self.version += 1

        self.model.on_change(_on_python_change, silenceable=True)

        weak_self = weakref.ref(self)

        def _on_preload(key: str) -> None:
            if not _is_http_enabled():
                warnings.warn(
                    "Resource preloading (`model.preload(...)`) is disabled in Streamlit when HTTP "
                    "resource routes (`neoscope_routes()`) are not enabled; resources are sent inline instead.",
                    RuntimeWarning,
                    stacklevel=2,
                )
                return
            state_obj = weak_self()
            if state_obj is not None and key not in state_obj.pending_preloads:
                state_obj.pending_preloads.append(key)

        ResourceManager.get().on_preload(self.model, _on_preload)

    def consume_patch(self) -> tuple[dict[str, Any], bool]:
        """Return and clear the accumulated incremental patch along with its `is_full_sync` flag."""
        patch = dict(self.pending_patch)
        self.pending_patch.clear()
        full_sync = self.is_full_sync
        self.is_full_sync = False
        return patch, full_sync

    def consume_preloads(self) -> list[str]:
        """Return and clear the list of resource keys to preload on the frontend."""
        preloads = list(self.pending_preloads)
        self.pending_preloads.clear()
        return preloads

    def request_full_sync(self) -> None:
        """Schedule a complete model snapshot for the next render pass."""
        self.pending_patch = self.widget_model_dump()
        self.is_full_sync = True
        self.version += 1

    def widget_model_dump(self):
        """Return a complete JSON-serializable snapshot of the model state."""
        return self.model.model_dump(mode="json", context={"inline_resources": not _is_http_enabled()})


def _resolve_widget_key(widget: BaseWidgetModel, key: Any) -> str:
    """Compute a deterministic base key across reruns when `key` is not explicitly provided."""
    if key is not None:
        if not isinstance(key, str):
            raise TypeError(f"key must be a string or None, got {type(key).__name__}")
        if key.startswith("__"):
            raise ValueError(f"key cannot start with double underscores '__', got {key}")
        if key.startswith("_neoscope"):
            raise ValueError(f"key cannot start with '_neoscope', got {key}")
        return str(key)
    frame = sys._getframe(2)  # 0: _resolve_widget_key, 1: render_streamlit, 2: user caller
    return f"auto_{widget.widget_name()}_{frame.f_code.co_filename}:{frame.f_lineno}"


def _get_widgets_registry() -> dict[str, WidgetPersistentState[Any]]:
    """Return the internal `st.session_state['_neoscope']['widgets']` registry."""
    from ..utils.safe_import import streamlit as st

    root = st.session_state.setdefault(_NEOSCOPE_STATE_ROOT, {"widgets": {}})
    return root.setdefault("widgets", {})
