from typing import Literal

from pydantic import Field

from glakit.bezier import BSpline
from glakit.geometry import IntPointArray, IntRect, PointArray
from neoscope.utils.color_scale import DiscreteColorScale

from ..base import computed_field
from .layer2d_base import BaseLayer2D

# fmt: off
type Symbol = Literal['asterisk', 'circle', 'cross', 'diamond', 'diamond2', 'plus', 'square', 'square2', 'star', 'triangle', 'triangle2', 'wye', 'times']
# fmt: on


class GraphLayer(BaseLayer2D, layer_type="Graph"):
    node_pos: PointArray
    """ Node positions in 2D space. Each node is represented by a point (x, y). """

    edge_list: IntPointArray
    """ List of edges, where each edge is represented by a pair of node indices."""

    edge_curves: list[IntPointArray] | None = None
    """ Optional list of edge curves, where each curve is represented by a sequence of pixels."""

    edge_paths: list[BSpline | list[tuple[BSpline, str]]] | None = None
    """ Optional list of edge paths, where each path is represented by a B-spline curve.
    Alternatively, an edge path can be represented by a sequence of pairs composed of a B-spline curve and a string specifying the dash pattern (e.g., "5 2" for a dashed line with 5 pixels on and 2 pixels off, "none" for a solid line). This allows part of the edge to be dashed and part to be solid.
    """

    # Parameters
    node_symbol: Symbol | list[Symbol] = "circle"
    """ Symbol used to represent nodes. Can be a single symbol for all nodes or a list of symbols for each node."""

    node_fill_color: DiscreteColorScale = Field(default_factory=lambda: DiscreteColorScale(["white"]))
    """ Color scale for node colors. Can be a single color for all nodes or a mapping of node indices to colors."""

    node_color: DiscreteColorScale = Field(default_factory=lambda: DiscreteColorScale(["white"]))
    """ Color scale for node stroke colors. Can be a single color for all nodes or a mapping of node indices to colors."""

    node_size: float = 10.0
    """ Size of the nodes in pixels."""

    node_stroke_width: float = 2.0
    """ Width of the node strokes in pixels."""

    edge_mode: Literal["line", "bspline", "curve", "auto"] = "auto"
    """ Mode of rendering the graph. Can be 'line' for straight lines in between nodes, 'bspline' for B-spline curves, or 'curves' for pixel-based curves."""

    edge_color: DiscreteColorScale
    """ Color scale for edge colors. Can be a single color for all edges or a mapping of edge indices to colors."""

    edge_width: float | list[float] = 3.0
    """ Width of the edges in pixels. Can be a single width for all edges or a list of widths for each edge."""

    @computed_field("node_pos")
    @property
    def bbox(self) -> IntRect:
        """Compute the bounding box of the graph layer based on node positions."""
        if self.node_pos is not None and len(self.node_pos) > 0:
            min_x, min_y = self.node_pos.min(axis=0)
            max_x, max_y = self.node_pos.max(axis=0)
            return IntRect((min_x, min_y), (max_x, max_y))
        else:
            return IntRect.empty()
