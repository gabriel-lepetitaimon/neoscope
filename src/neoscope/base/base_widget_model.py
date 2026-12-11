from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, Self

import pydantic
from pydantic import PrivateAttr

from neoscope.utils import ContextFlag

from .base_model import _DELETED, BaseModel
from .resources import RSC_PREFIX, _CachedValue

_WIDGET_KEY = "__WIDGET__"

if TYPE_CHECKING:
    from .anywidget import NeoscopeAnyWidget
    from .streamlit import WidgetPersistentState


@pydantic.dataclasses.dataclass
class ChangeWatcherOptions:
    silenceable: bool = True
    partial_dict_update: bool = False


class BaseWidgetModel(BaseModel):
    def __init_subclass__(cls, widget: str | None = None, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if widget is not None and not hasattr(cls, _WIDGET_KEY):
            setattr(cls, _WIDGET_KEY, widget)

    widget_id: str = pydantic.Field(default_factory=lambda: uuid.uuid4().hex)
    """Unique identifier for this widget instance, used to reference it from other widgets."""

    disabled_frontend_sync: list[str] = pydantic.Field(default_factory=list)
    """Paths relative to this widget whose Frontend -> Python synchronization is disabled."""

    height: str | int | None = None
    """Height of the widget in pixels. If None, the height will be determined automatically by the frontend."""

    resizable: bool = True
    """Whether the widget height can be resized by the user in the frontend."""

    _change_watchers: list[tuple[ChangeWatcherOptions, Callable[[str, Any], None]]] = PrivateAttr(default_factory=list)
    _command_watchers: list[Callable[[str, list[Any]], None]] = PrivateAttr(default_factory=list)
    _pending_commands: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _silence_change_notifications: ContextFlag = PrivateAttr(default_factory=ContextFlag)
    _anywidget_instance: NeoscopeAnyWidget[Self] | None = PrivateAttr(default=None)
    _streamlit_state: WidgetPersistentState[Self] | None = PrivateAttr(default=None)

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)

    def _init_private_state(self) -> None:
        super()._init_private_state()
        self._change_watchers = []
        self._command_watchers = []
        self._pending_commands = []
        self._silence_change_notifications = ContextFlag()
        self._anywidget_instance = None
        self._streamlit_state = None

    @classmethod
    def widget_name(cls) -> str:
        if not issubclass(cls, BaseWidgetModel):
            raise TypeError(f"cls must be a subclass of BaseWidgetModel, got {cls}")
        widget_name = getattr(cls, _WIDGET_KEY, None)
        if not isinstance(widget_name, str):
            widget_name = getattr(widget_name, "default", None)
        if widget_name is None:
            raise ValueError(f"Widget name not found for model {cls.__name__}")
        return widget_name

    ### WIDGET STATE WATCHERS & PROPAGATION ###
    def on_change(self, callback: Callable[[str, Any], None], silenceable: bool = False) -> None:
        options = ChangeWatcherOptions(silenceable=silenceable)
        self._change_watchers.append((options, callback))

    def _notify_change(self, field: str, value: Any) -> None:
        for options, watcher in self._change_watchers:
            if not options.silenceable or not self._silence_change_notifications:
                watcher(field, value)
        super()._notify_change(field, value)

    def on_command(self, callback: Callable[[str, list[Any]], None]) -> None:
        self._command_watchers.append(callback)

    def _notify_command(self, cmd_name: str, args: list[Any]) -> None:
        if self._command_watchers:
            for watcher in self._command_watchers:
                watcher(cmd_name, args)
        else:
            # Queue command when no live socket watcher is attached (Streamlit)
            self._pending_commands.append({"id": uuid.uuid4().hex, "type": cmd_name, "args": args})
        super()._notify_command(cmd_name, args)

    def drain_pending_commands(self) -> list[dict[str, Any]]:
        """Consume and clear queued imperative commands (used by Streamlit renderer)."""
        cmds = list(self._pending_commands)
        self._pending_commands.clear()
        return cmds

    ### STATE SYNCHRONIZATION ###
    def on_frontend_change(self, key: str | Sequence[str], value: Any) -> bool:
        """Update the model when a state patch is received from the frontend."""

        if isinstance(key, str):
            key = key.split(".")

        curr: Any = self
        for k in key[:-1]:
            curr = curr[k] if isinstance(curr, dict) else getattr(curr, k)
        last_key = key[-1]

        if value == _DELETED:
            if isinstance(curr, dict) and last_key in curr:
                with self._silence_change_notifications:
                    del curr[last_key]
                return True
            return False

        if isinstance(curr, BaseModel):
            raw_current = curr.__dict__.get(last_key)
            if isinstance(raw_current, _CachedValue) or (isinstance(value, str) and value.startswith(RSC_PREFIX)):
                return False

        with self._silence_change_notifications:
            try:
                if isinstance(curr, dict):
                    curr[last_key] = value
                else:
                    setattr(curr, last_key, value)
            except pydantic.ValidationError:
                return False
        return True

    ### ANYWIDGET INTEGRATION ###
    def anywidget(self) -> NeoscopeAnyWidget[Self]:
        if self._anywidget_instance is None:
            from .anywidget import render_anywidget

            self._anywidget_instance = render_anywidget(self)
        return self._anywidget_instance

    def _repr_mimebundle_(self, **kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]] | dict[str, Any] | None:
        return self.anywidget()._repr_mimebundle_(**kwargs)

    ### STREAMLIT INTEGRATION ###
    @classmethod
    def streamlit_component(cls) -> Callable[..., Any]:
        from .streamlit import streamlit_component

        if not hasattr(cls, "_streamlit_component"):
            cls._streamlit_component = streamlit_component(cls.widget_name())
        return cls._streamlit_component

    def streamlit(self, *, reset_callbacks: bool = False) -> None:
        """Render this user-managed widget instance in Streamlit.

        This method assumes that **you** own the widget's lifecycle: you instantiate the widget,
        store it in ``st.session_state``, attach event callbacks once upon creation,
        and mutate its fields directly in Python. Calling ``widget.streamlit()`` simply
        mounts and synchronizes the existing widget instance with the frontend.

        Warnings
        --------
        - **Persist the instance in ``st.session_state``**: Always store your widget in
          ``st.session_state`` before calling ``.streamlit()``. Otherwise, a brand-new
          widget with a new ``widget_id`` will be created on every rerun.
        - **Do not render the same instance twice in a single rerun**: Each widget instance
          must be rendered at most once per Streamlit script run.
        - **Mutate before rendering**: Perform Python-side state updates before calling
          ``widget.streamlit()`` so changes are sent to the frontend within the same rerun.

        Example
        -------
        >>> import streamlit as st
        >>> import neoscope as ns
        >>>
        >>> if "view" not in st.session_state:
        ...     view = ns.View2D(layers={"img": ns.ImageLayer(image=img)})
        ...     view.on_click(lambda pos: st.toast(f"Clicked at {pos}"))
        ...     st.session_state.view = view
        >>>
        >>> st.session_state.view.streamlit()
        >>> ns.LayerOpacitySlider(st.session_state.view["img"]).streamlit()

        See Also
        --------
        render_streamlit : Streamlit-managed lifecycle where Neoscope instantiates and
            persists the widget automatically and returns the live model on each rerun.
        """
        from .streamlit import render_user_streamlit

        render_user_streamlit(self, reset_callbacks=reset_callbacks)


class ViewerWidget(BaseWidgetModel):
    """Base class for all standalone or Mosaic-embeddable viewer widgets."""

    _widget_types_registry: ClassVar[dict[str, type[ViewerWidget]]] = {}
    widget_type: str = pydantic.Field(default="")

    def __init_subclass__(cls, *, widget: str | None = None, **kwargs: Any) -> None:
        super().__init_subclass__(widget=widget, **kwargs)
        if widget is not None:
            cls.__annotations__["widget_type"] = Literal[widget]  # type: ignore
            cls.widget_type = widget
            ViewerWidget._widget_types_registry[widget] = cls


def validate_viewer_widget(value: Any, handler: Any) -> ViewerWidget:
    # 0. Handle ViewerWidget instances (both current class and stale hot-reloaded instances)
    widget_type = getattr(value, "widget_type", None)
    if isinstance(widget_type, str) and widget_type in ViewerWidget._widget_types_registry:
        target_cls = ViewerWidget._widget_types_registry[widget_type]
        if type(value) is not target_cls:
            return target_cls.reconstruct_from(value)
        return value

    # 1. For dictionaries, we check for the 'widget_type' key and delegate validation to the appropriate subclass
    if isinstance(value, dict):
        widget_type = value.get("widget_type")
        target_cls = ViewerWidget._widget_types_registry.get(widget_type) if isinstance(widget_type, str) else None
        if target_cls is None:
            raise ValueError(
                f'Unknown viewer widget type "{widget_type}". '
                f"Available types: {list(ViewerWidget._widget_types_registry.keys())}"
            )
        return target_cls.model_validate(value)

    # 2. Otherwise we delegate to the default handler, which will raise an error if the value is not valid
    return handler(value)


AnyViewerWidget = Annotated[pydantic.SerializeAsAny[ViewerWidget], pydantic.WrapValidator(validate_viewer_widget)]
