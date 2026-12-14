from __future__ import annotations

import os
import sys
import warnings
import weakref
from collections.abc import Callable
from typing import Any

import pydantic

from .base_model import ChangeSource, is_deleted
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
    factory: MODEL | Callable[[], MODEL], key: Any = None, *, reset_callbacks: bool = True
) -> MODEL:
    """Render a Streamlit-managed Neoscope widget and return the persistent live model.

    This function mirrors native Streamlit widgets (such as ``st.selectbox`` or ``st.slider``):
    Neoscope creates the widget once on initial mount, persists it internally in
    ``st.session_state``, and **returns the live persistent model** which may have been mutated by frontend
    or Python-side state updates.
    The initial ``factory`` argument is only evaluated on first mount or when ``key`` changes.

    This mode is ideal for standalone widgets where you want minimal boilerplate and
    prefer interacting with the returned model inline during each script rerun.

    Best Practices
    --------------
    - **Prefer a factory callable** (``render_streamlit(lambda: View2D(...), key="v")``)
      over passing a pre-built instance when initializing heavy data, so large images
      or graphs are not re-constructed and discarded on subsequent reruns.
    - **Always use the returned object**: Attach callbacks and read or mutate fields
      on the model returned by ``render_streamlit(...)``, never on the initial value
      passed as input.
    - **Callbacks are reset per rerun by default** (``reset_callbacks=True``), so you can
      safely attach handlers inline on every script rerun without duplicating listeners.

    Warnings
    --------
    - **Ignoring the return value**: Mutating ``init_widget`` before or after
      ``render_streamlit(init_widget)`` has no effect after the first run—always use
      ``live_widget = render_streamlit(...)``.
    - **Coupled widgets**: If another widget needs a reference to your view (e.g.,
      ``LayerOpacitySlider(view["layer"])``), use the returned ``live_widget`` or switch
      to the user-managed pattern via ``widget.streamlit()``.

    Example
    -------
    >>> import streamlit as st
    >>> import neoscope as ns
    >>>
    >>> view = ns.render_streamlit(
    ...     lambda: ns.View2D(layers={"img": ns.ImageLayer(image=img)}),
    ...     key="main_view",
    ... )
    >>> view.on_click(lambda pos: st.toast(f"Clicked at {pos}"))
    >>> st.write("Current opacity:", view["img"].opacity)

    See Also
    --------
    BaseWidgetModel.streamlit : User-managed lifecycle when you store and control the
        widget instance yourself in ``st.session_state``.
    """
    from ..utils.safe_import import streamlit as st

    base_key = _resolve_widget_key(key)
    registry = _get_widgets_registry()

    if base_key not in registry:
        initial_model: MODEL = factory() if callable(factory) else factory
        registry[base_key] = WidgetPersistentState(model=initial_model)
        if key is not None:
            st.session_state[key] = initial_model

    return registry[base_key].render(f"_neoscope_comp_{base_key}", reset_callbacks=reset_callbacks)


def render_user_streamlit(widget: BaseWidgetModel, *, reset_callbacks: bool = False) -> None:
    if not isinstance(widget, BaseWidgetModel):
        raise TypeError(f"Expected a BaseWidgetModel instance, got {type(widget).__name__}")

    if widget._streamlit_state is None:
        widget._streamlit_state = WidgetPersistentState(model=widget)

    widget._streamlit_state.render(f"_neoscope_comp_{widget.widget_id}", reset_callbacks=reset_callbacks)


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

    _last_render_token: tuple[int, int, int] | None = pydantic.PrivateAttr(default=None)

    def model_post_init(self, __context: Any) -> None:
        """Initialize full snapshot patch and attach change & preload watchers on `self.model`."""
        ctx = {"inline_resources": not _is_http_enabled()}
        if not self.pending_patch:
            self.pending_patch = self.model.model_dump(mode="json", context=ctx)

        weak_self = weakref.ref(self)

        def _on_python_change(field_path: str, value: Any, source: ChangeSource) -> None:
            if source == "frontend":
                return
            state_obj = weak_self()
            if state_obj is None:
                return
            prefix = field_path + "."
            for k in [k for k in state_obj.pending_patch if k.startswith(prefix)]:
                del state_obj.pending_patch[k]

            if not is_deleted(value):
                value = state_obj.model.serialize_field(
                    field_path, context={"inline_resources": not _is_http_enabled()}
                )
            state_obj.pending_patch[field_path] = value
            state_obj.version += 1

        self.model.on_change(_on_python_change, recursive=True)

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

    def render(self, comp_key: str, *, reset_callbacks: bool = True) -> MODEL:
        from ..utils.safe_import import streamlit as st

        run_token = _current_run_token()
        if run_token is not None and self._last_render_token == run_token:
            warnings.warn(
                f"Widget '{self.model.widget_name()}' (id={self.model.widget_id!r}) was rendered more than once "
                "in the same Streamlit rerun. Each widget instance may only be rendered once per run."
            )
        self._last_render_token = run_token

        persistent_model = self.model
        component = persistent_model.streamlit_component()
        patch_to_send, is_full_sync = self.consume_patch()

        def _get_trigger(attr: str) -> Any:
            comp_state = st.session_state.get(comp_key)
            if comp_state is None:
                return None
            return comp_state.get(attr) if isinstance(comp_state, dict) else getattr(comp_state, attr, None)

        def _handle_frontend_patch() -> None:
            patch = _get_trigger("patch")
            if isinstance(patch, dict):
                for field_path, new_value in patch.items():
                    persistent_model.set_field(field_path, new_value, source="frontend")

        def _handle_frontend_event() -> None:
            _handle_frontend_patch()
            ev = _get_trigger("event")
            if not isinstance(ev, dict) or "type" not in ev:
                return
            seq = ev.get("seq")
            if seq is not None and seq == self.last_event_seq:
                return
            self.last_event_seq = seq
            persistent_model._dispatch_event(
                ev["type"],
                args=ev.get("args", ()),
                kwargs=ev.get("kwargs", {}),
            )

        def _handle_sync_full() -> None:
            self.request_full_sync()

        payload: dict[str, Any] = {"_version": self.version}
        if patch_to_send:
            payload["_patch"] = patch_to_send
        if is_full_sync:
            payload["_full"] = True
        if commands := persistent_model.drain_pending_commands():
            payload["_commands"] = commands
        if preloads := self.consume_preloads():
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


def _resolve_widget_key(key: Any) -> str:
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
    return f"auto_{frame.f_code.co_filename}:{frame.f_lineno}"


def _get_widgets_registry() -> dict[str, WidgetPersistentState[Any]]:
    """Return the internal `st.session_state['_neoscope']['widgets']` registry."""
    from ..utils.safe_import import streamlit as st

    root = st.session_state.setdefault(_NEOSCOPE_STATE_ROOT, {"widgets": {}})
    return root.setdefault("widgets", {})


def _current_run_token() -> tuple[int, int, int] | None:
    try:
        from streamlit.runtime.scriptrunner import get_script_run_ctx

        ctx = get_script_run_ctx()
        if ctx is not None:
            return (id(ctx), getattr(ctx, "script_run_count", 0), getattr(ctx, "current_fragment_id", -1))
    except Exception:  # noqa: BLE001, S110
        pass
    return None
