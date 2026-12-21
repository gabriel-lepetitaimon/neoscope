###################################################
# Define package-level metadata and asset directory
###################################################
import pathlib
import tomllib

from .utils import recursive_get

_ROOT = pathlib.Path(__file__).parent

try:
    with open(_ROOT / "pyproject.toml", "rb") as f:
        meta = tomllib.load(f)
except Exception:
    __version__ = "unknown"
    __asset_dir__ = _ROOT / "static"
else:
    __version__ = recursive_get(meta, ("project", "version"), default="unknown")
    _asset_dir = recursive_get(meta, ("tool", "streamlit", "component", "components", "asset_dir"), default="static")
    __asset_dir__ = _ROOT / _asset_dir


###################################################
# Package-level imports for convenience
###################################################
from .base import BaseModel, BaseWidgetModel, ClickEvent, HelloButton
from .base.streamlit import neoscope_routes, render_streamlit
from .image_viewer import ImageViewer
from .layer_opacity_slider import LayerOpacitySlider, LayersParamInspector
from .layers2d import ColorMapLayer, GraphLayer, GroupLayer, LabelMapLayer
from .mosaic import Mosaic
from .view2d import View2D


class layers:
    Image = ColorMapLayer
    Graph = GraphLayer
    Label = LabelMapLayer
    Group = GroupLayer


###################################################
# Define vscode_theme()
###################################################
def vscode_theme(override_jupyter: bool = False):
    from functools import reduce

    from IPython.display import display
    from ipywidgets import HTML

    # Background disabling
    background_css = """
    .cell-output-ipywidget-background {
            background: transparent !important;
    }"""
    BaseWidgetModel.set_global_css(background_css)

    if override_jupyter:
        # Redefine root variables colors to match VSCode theme
        root_vars = {}
        root_vars["jp-widgets-color"] = "neoscope-foreground-color"

        root_vars["jp-widgets-slider-handle-border-color"] = (("vscode-input-border", "jp-border-color"),)
        root_vars["jp-widgets-slider-handle-background-color"] = (
            "vscode-scrollbarSlider-background",
            "jp-layout-color1",
        )
        root_vars["jp-widgets-slider-active-handle-color"] = ("vscode-focusBorder", "jp-brand-color1")

        root_vars["jp-widgets-input-color"] = ("vscode-input-foreground", "jp-ui-font-color1")
        root_vars["jp-widgets-input-background-color"] = ("vscode-input-background", "jp-layout-color1")
        root_vars["jp-widgets-input-border-color"] = ("vscode-input-border", "jp-border-color")
        root_vars["jp-widgets-slider-active-handle-color"] = ("vscode-inputOption-activeForeground", "jp-brand-color1")
        root_vars["jp-widgets-input-focus-border-color"] = ("vscode-inputOption-activeBorder", "jp-brand-color2")

        root_vars_css = "\n".join(
            f"    --{var_name}: "
            + reduce(lambda x, y: f"var(--{y}, {x})", reversed(var_values[:-1]), f"var(--{var_values[-1]})")
            + ";"
            for var_name, var_values in root_vars.items()
        )

        css = background_css + "\n:root {" + root_vars_css + "}"
        display(HTML(f"<style>{css}</style>"))
