from __future__ import annotations

import base64
import sys
from collections.abc import Callable
from typing import Any

import pydantic

from ..utils.safe_import import streamlit as st
from .base_widget_model import BaseWidgetModel
from .resources import RSC_PREFIX, ResourceManager

_HTTP_ENDPOINT_ENABLED = False
_NEOSCOPE_STATE_ROOT = "_neoscope"
NEOSCOPE_RSC_PATH = "/_neoscope/resources/{key:path}"


def streamlit_component(widget_name: str) -> Callable[..., Any]:
    return st.components.v2.component(  # type: ignore
        name=f"neoscope.{widget_name}",
        html='<div class="react-root neoscope-widget"></div>',
        js=f"{widget_name}-streamlit.js",
        css=f"{widget_name}-streamlit.css",
    )


def render_streamlit[MODEL: BaseWidgetModel](widget: MODEL, key: Any = None, *, reset_callbacks: bool = True) -> MODEL:
    """Render a persistent Neoscope widget in Streamlit.

    `widget` defines the initial model state on first mount. Subsequent reruns return
    the persistent model instance stored in `st.session_state`, updated by frontend
    interactions and Streamlit event callbacks.

    By default (`reset_callbacks=True`), event handlers registered on the returned model
    are cleared right after the component's trigger phase so re-registering them on each
    script rerun does not duplicate listeners.
    """
    base_key = _resolve_widget_key(widget, key)
    comp_key = f"_neoscope_comp_{base_key}"
    registry = _get_widgets_registry()

    # Support explicit model replacement via `st.session_state[key] = NewModel(...)`
    user_session_model = st.session_state.get(key) if key is not None else None
    if isinstance(user_session_model, type(widget)):
        existing = registry.get(base_key)
        if existing is not None and user_session_model is not existing.model:
            registry[base_key] = WidgetPersistentState(model=user_session_model)

    if base_key not in registry:
        initial_model: MODEL = user_session_model if isinstance(user_session_model, type(widget)) else widget
        registry[base_key] = WidgetPersistentState(model=initial_model)
        if key is not None:
            st.session_state[key] = initial_model

    state: WidgetPersistentState[MODEL] = registry[base_key]
    persistent_model = state.model
    component = persistent_model.streamlit_component()

    # Build incremental diff payload (only changes since last render)
    patch_to_send, is_full_sync = state.consume_patch()

    # Fallback base64 resource bundling when `st.App` HTTP routes are not active
    resources_payload: dict[str, str] = {}
    if not _HTTP_ENDPOINT_ENABLED and patch_to_send:
        needed_rsc_keys = _extract_resource_keys(patch_to_send)
        manager = ResourceManager.get()
        for rsc_key in needed_rsc_keys:
            if rsc_key not in state.sent_rsc:
                entry = manager.get_resource(rsc_key)
                if entry is not None:
                    resources_payload[rsc_key] = base64.b64encode(entry.data).decode("ascii")
                    state.sent_rsc.add(rsc_key)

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

    def _handle_fetch_rsc() -> None:
        req = _get_trigger("fetchRsc")
        if isinstance(req, dict) and isinstance(req.get("key"), str):
            rsc_key = req["key"]
            state.sent_rsc.discard(rsc_key)
            if not _HTTP_ENDPOINT_ENABLED:
                entry = ResourceManager.get().get_resource(rsc_key)
                if entry is not None:
                    state.pending_patch[f"__rsc__{rsc_key}"] = rsc_key

    payload: dict[str, Any] = {
        "_patch": patch_to_send,
        "_is_full_sync": is_full_sync,
        "_version": state.version,
        "_resources": resources_payload,
        "_commands": persistent_model.drain_pending_commands(),
        "_http_rsc_enabled": _HTTP_ENDPOINT_ENABLED,
    }

    component(
        key=comp_key,
        data=payload,
        on_patch_change=_handle_frontend_patch,
        on_event_change=_handle_frontend_event,
        on_syncFull_change=_handle_sync_full,
        on_fetchRsc_change=_handle_fetch_rsc,
    )

    if reset_callbacks:
        persistent_model._clear_event_handlers()
    return persistent_model


def neoscope_routes() -> list[Any]:
    """Return Starlette routes to serve Neoscope binary resources directly over HTTP via `st.App`."""
    global _HTTP_ENDPOINT_ENABLED
    from starlette.requests import Request
    from starlette.responses import Response
    from starlette.routing import Route

    _HTTP_ENDPOINT_ENABLED = True

    async def serve_resource(request: Request) -> Response:
        key = request.path_params.get("key", "")
        if not key.startswith(RSC_PREFIX):
            return Response(status_code=400, content=b"Invalid resource key")

        entry = ResourceManager.get().get_resource(key)
        if entry is None:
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

    sent_rsc: set[str] = pydantic.Field(default_factory=set)
    """Set of `rsc::` resource keys already delivered via base64 fallback in this session."""

    last_event_seq: int | None = None
    """Sequence number of the last processed frontend event, preventing duplicate callback execution across reruns."""

    def model_post_init(self, __context: Any) -> None:
        """Initialize full snapshot patch and attach a silenceable change watcher on `self.model`."""
        if not self.pending_patch:
            self.pending_patch = self.model.model_dump(mode="json")

        def _on_python_change(field_path: str, value: Any) -> None:
            self.pending_patch[field_path] = value
            self.version += 1

        self.model.on_change(_on_python_change, silenceable=True)

    def consume_patch(self) -> tuple[dict[str, Any], bool]:
        """Return and clear the accumulated incremental patch along with its `is_full_sync` flag."""
        patch = dict(self.pending_patch)
        self.pending_patch.clear()
        full_sync = self.is_full_sync
        self.is_full_sync = False
        return patch, full_sync

    def request_full_sync(self) -> None:
        """Schedule a complete model snapshot for the next render pass."""
        self.pending_patch = self.model.model_dump(mode="json")
        self.is_full_sync = True
        self.version += 1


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
    root = st.session_state.setdefault(_NEOSCOPE_STATE_ROOT, {"widgets": {}})
    return root.setdefault("widgets", {})


def _extract_resource_keys(payload: Any) -> set[str]:
    keys: set[str] = set()
    if isinstance(payload, str) and payload.startswith(RSC_PREFIX):
        keys.add(payload)
    elif isinstance(payload, dict):
        for v in payload.values():
            keys.update(_extract_resource_keys(v))
    elif isinstance(payload, list):
        for item in payload:
            keys.update(_extract_resource_keys(item))
    return keys
