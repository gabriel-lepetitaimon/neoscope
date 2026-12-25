from __future__ import annotations

import uuid
import weakref
from collections.abc import Callable
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, Self

import pydantic
from pydantic import PrivateAttr

from glakit.geometry import Point

from .base_model import BaseModel

_WIDGET_KEY = "__WIDGET__"

if TYPE_CHECKING:
    from .anywidget import NeoscopeAnyWidget
    from .streamlit import WidgetPersistentState


@pydantic.dataclasses.dataclass
class ChangeWatcherOptions:
    silenceable: bool = True
    partial_dict_update: bool = False


class BaseWidgetModel(BaseModel):
    _global_css: ClassVar[str] = ""
    _live_widgets: ClassVar[weakref.WeakSet[BaseWidgetModel]] = weakref.WeakSet()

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

    globalCss: str = pydantic.Field(default_factory=lambda: BaseWidgetModel._global_css)
    """Global CSS rules shared across all widget instances."""

    css: str = ""
    """Scoped CSS rules applied exclusively to this widget instance."""

    _command_watchers: list[Callable[[str, list[Any]], None]] = PrivateAttr(default_factory=list)
    _pending_commands: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _anywidget_instance: NeoscopeAnyWidget[Self] | None = PrivateAttr(default=None)
    _streamlit_state: WidgetPersistentState[Self] | None = PrivateAttr(default=None)

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)

    def _init_private_state(self) -> None:
        super()._init_private_state()
        self._command_watchers = []
        self._pending_commands = []
        self._anywidget_instance = None
        self._streamlit_state = None
        BaseWidgetModel._live_widgets.add(self)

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

    @classmethod
    def set_global_css(cls, css: str) -> None:
        """Set global CSS rules applied to all existing and future widget instances."""
        BaseWidgetModel._global_css = css
        for widget in list(BaseWidgetModel._live_widgets):
            widget.globalCss = css

    @classmethod
    def global_css(cls) -> str:
        """Get the current global CSS rules applied to all widget instances."""
        return BaseWidgetModel._global_css

    ### COMMANDS ###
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


type ModifierKey = Literal["alt", "ctrl", "shift", "meta"]
type MouseButton = Literal["left", "middle", "right", "back", "forward"]


class ClickEvent(pydantic.BaseModel, frozen=True):
    """Event data for a click event on the image viewer."""

    y: float
    """The y-coordinate of the click event."""

    x: float
    """The x-coordinate of the click event."""

    @property
    def cursor(self) -> Point:
        """The cursor position as a Point object."""
        return Point(self.y, self.x)

    modifiers: tuple[ModifierKey, ...] = ()
    """The modifier keys pressed during the click event."""

    button: int | None = None
    """The mouse button pressed during the click event (0 for left, 1 for middle, 2 for right)."""

    buttons: tuple[int, ...] = ()
    """The buttons pressed during the click event."""

    @property
    def mouse_button(self) -> MouseButton | None:
        """The mouse button pressed during the click event as a MouseButton enum."""
        if self.button is None or self.pointerType != "mouse":
            return None
        mapping: dict[int, MouseButton] = {0: "left", 1: "middle", 2: "right", 3: "back", 4: "forward"}
        return mapping.get(self.button)

    @property
    def mouse_buttons(self) -> tuple[MouseButton, ...]:
        """The buttons pressed during the click event as a tuple of MouseButton enums."""
        mapping: dict[int, MouseButton] = {0: "left", 1: "middle", 2: "right", 3: "back", 4: "forward"}
        return tuple(mapping[b] for b in self.buttons if b in mapping)

    pointerId: int | None = None
    """The ID of the pointer that triggered the click event."""

    pointerType: Literal["mouse", "touch", "pen"] = "mouse"
    """The type of the pointer that triggered the click event."""

    pressure: float = 0.0
    """The pressure of the pointer that triggered the click event."""

    tiltX: float = 0.0
    """The x-tilt of the pen that triggered the click event."""

    tiltY: float = 0.0
    """The y-tilt of the pen that triggered the click event."""

    class Element(pydantic.BaseModel, frozen=True):
        """Information about the element that was clicked."""

        path: list[str]
        """The path to the clicked element in the scene graph."""
        id: int
        """The unique identifier of the clicked element."""

        def __str__(self) -> str:
            return f"{'.'.join(self.path)}[{self.id}]"

    element: Element | None = None
