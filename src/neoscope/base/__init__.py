from .base_model import BaseModel, command, event, event_subscribe
from .base_widget_model import BaseWidgetModel


class HelloButton(BaseWidgetModel, widget="HelloButton"):
    value: int = 0

    @event_subscribe("click")
    def on_click(self, value: int) -> None:
        """Register a callback for the click event. The callback will receive the current value of the button."""
