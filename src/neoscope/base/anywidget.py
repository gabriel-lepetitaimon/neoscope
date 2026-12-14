from __future__ import annotations

import asyncio
import weakref
from typing import Any

from .. import __asset_dir__
from ..utils.safe_import import anywidget, traitlets
from .base_model import _DELETED, ChangeSource, is_deleted
from .base_widget_model import _WIDGET_KEY, BaseWidgetModel
from .resources import ResourceManager

_FRONTEND_DATA_KEY = "_frontend_data"
CHUNK_SIZE = 1024 * 1024  # 1 MiB per binary chunk
PATCH_DEBOUNCE_SEC = 0.005  # 5 ms


def render_anywidget[MODEL: BaseWidgetModel](widget: MODEL) -> NeoscopeAnyWidget[MODEL]:
    return NeoscopeAnyWidget[MODEL].specialize(type(widget))(model=widget)


class NeoscopeAnyWidget[MODEL: BaseWidgetModel](anywidget.AnyWidget):
    _frontend_data = traitlets.Dict().tag(sync=True)
    _cached_resources = traitlets.Dict().tag(sync=True)

    def __init__(self, model: MODEL):
        super().__init__()
        self._model: MODEL = model
        self._python_version = 0
        self._last_frontend_version = 0
        self._active_transfers: dict[str, asyncio.Task[Any]] = {}
        self._pending_patch: dict[str, Any] = {}
        self._flush_handle: asyncio.TimerHandle | None = None

        setattr(self, _FRONTEND_DATA_KEY, model.model_dump(mode="json") | {"__version__": self._python_version})
        self.on_msg(self.on_msg_received)
        model.on_change(self.on_python_model_change, recursive=True)
        model.on_command(self.on_python_command)

        weak_self = weakref.ref(self)
        ResourceManager.get().on_preload(
            model,
            lambda key: self._schedule_stream(key) if (self := weak_self()) is not None else None,
        )

    def on_python_command(self, cmd_name: str, args: list[Any]) -> None:
        """Forward an imperative command call from Python to the frontend store."""
        # Flush pending state updates first so the command runs against up-to-date state
        self._flush_pending_patch()
        self.send({"command": {"type": cmd_name, "args": args}})

    def _schedule_stream(self, key: str) -> None:
        """Schedule an asynchronous chunked binary transfer for `key` if not already in flight."""
        if key in self._active_transfers:
            return
        task = asyncio.create_task(self._stream_resource(key))
        self._active_transfers[key] = task
        task.add_done_callback(lambda _t, k=key: self._active_transfers.pop(k, None))

    def _flush_pending_patch(self) -> None:
        """Send all accumulated state changes in a single batched message."""
        if self._flush_handle is not None:
            self._flush_handle.cancel()
            self._flush_handle = None

        if not self._pending_patch:
            return

        patch = dict(self._pending_patch)
        self._pending_patch.clear()
        self._python_version += 1
        self.send({"patch": patch, "__version__": self._python_version})

    def on_python_model_change(self, field: str, value: Any, source: ChangeSource) -> None:
        if source == "frontend":
            return

        model = self._model
        if model is None:
            return

        # Remove any stale nested updates shadowed by this parent replacement/deletion
        prefix = f"{field}."
        for k in [k for k in self._pending_patch if k.startswith(prefix)]:
            del self._pending_patch[k]

        self._pending_patch.pop(field, None)
        self._pending_patch[field] = _DELETED if is_deleted(value) else model.serialize_field(field)

        if self._flush_handle is None:
            try:
                loop = asyncio.get_running_loop()
                self._flush_handle = loop.call_later(PATCH_DEBOUNCE_SEC, self._flush_pending_patch)
            except RuntimeError:
                # No running event loop (e.g. synchronous unit tests): flush immediately
                self._flush_pending_patch()

    def on_msg_received(self, widget: Any, msg: Any, buffers: Any) -> None:
        """Handle custom messages received from the frontend (events, state patches, resource fetches)."""
        model = self._model
        self._last_received_msg = msg
        if model is None:
            return

        # 0. Asynchronous heavy resource fetch request
        if (fetch_key := msg.get("fetchRsc")) is not None and isinstance(fetch_key, str):
            self._schedule_stream(fetch_key)
            return

        # 1. UI Event messages (e.g., click)
        if (event_msg := msg.get("event")) is not None and isinstance(event_msg, dict):
            event_type = event_msg.get("type")
            if isinstance(event_type, str):
                model._dispatch_event(
                    event_type,
                    args=event_msg.get("args", []),
                    kwargs=event_msg.get("kwargs", {}),
                )

        # 2. Frontend state patch messages (e.g., input value change)
        if (patch := msg.get("patch")) is not None and isinstance(patch, dict):
            incoming_version = msg.get("__version__")
            if isinstance(incoming_version, int):
                if incoming_version <= self._last_frontend_version:
                    return
                self._last_frontend_version = incoming_version

            for key, new_value in patch.items():
                # Skip keys that have a newer, unsent Python mutation queued in `_pending_patch`
                if key in self._pending_patch:
                    continue
                model.set_field(key, new_value, source="frontend")

    async def _stream_resource(self, key: str) -> None:
        """Asynchronously stream a binary resource in chunks over anywidget buffers."""
        entry = ResourceManager.get().get_resource(key)
        if entry is None:
            self.send({"rscError": key, "reason": "not_found"})
            return

        # Acquire a temporary reference handle during transfer to prevent premature eviction
        handle = ResourceManager.get().acquire(key)
        try:
            data = entry.data
            total_bytes = len(data)
            total_chunks = max(1, (total_bytes + CHUNK_SIZE - 1) // CHUNK_SIZE)

            for idx in range(total_chunks):
                start = idx * CHUNK_SIZE
                end = min(start + CHUNK_SIZE, total_bytes)
                chunk = data[start:end]
                self.send(
                    {
                        "rscChunk": {
                            "key": key,
                            "index": idx,
                            "totalChunks": total_chunks,
                            "totalBytes": total_bytes,
                            "offset": start,
                        }
                    },
                    buffers=[chunk],
                )
                # Yield control back to the event loop between chunks
                await asyncio.sleep(0)
        finally:
            del handle

    @classmethod
    def specialize(cls, model_cls: type[MODEL]) -> type[NeoscopeAnyWidget[MODEL]]:
        """Create a specialized AnyWidget class for the given model type."""
        if not issubclass(model_cls, BaseWidgetModel):
            raise TypeError(f"model must be a subclass of BaseWidgetModel, got {model_cls}")

        if hasattr(model_cls, "_anywidget_cls"):
            return model_cls._anywidget_cls  # type: ignore

        widget_name = getattr(model_cls, _WIDGET_KEY, None)
        if not isinstance(widget_name, str):
            widget_name = getattr(widget_name, "default", None)

        specialized_cls = type(
            f"{widget_name}_AnyWidget",
            (NeoscopeAnyWidget,),
            {
                "_esm": __asset_dir__ / f"{widget_name}-anywidget.js",
                "_css": __asset_dir__ / f"{widget_name}-anywidget.css",
            },
        )

        model_cls._anywidget_cls = specialized_cls  # type: ignore
        return specialized_cls
