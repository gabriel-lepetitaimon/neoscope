from .base_model import BaseModel, command, computed_field, event, event_subscribe
from .base_widget_model import BaseWidgetModel, ViewerWidget, ClickEvent
from .resources import CachedResource


class HelloButton(BaseWidgetModel, widget="HelloButton"):
    value: int = 0

    @event_subscribe("click")
    def on_click(self, value: int) -> None:
        """Register a callback for the click event. The callback will receive the current value of the button."""

    @command("onIncrement")
    def increment(self, amount: int = 1) -> None:
        """Increment the button's value by the specified amount. This command is forwarded to the frontend."""
