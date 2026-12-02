from collections.abc import Sequence
from types import EllipsisType
from typing import ClassVar, Literal, Self

import numpy as np
from pydantic import Field, model_validator

from glakit.bezier import BSpline
from glakit.geometry import IntPointArray, IntRect, PointArray
from glakit.profiling import watch
from neoscope.base.base_model import command

from ..base import BaseModel, computed_field
from ..base.fields import IntPairArray
from ..utils.color_scale import DiscreteColorScale
from .layer2d_base import BaseLayer2D

# fmt: off
type Symbol = Literal['asterisk', 'circle', 'cross', 'diamond', 'diamond2', 'plus', 'square', 'square2', 'star', 'triangle', 'triangle2', 'wye', 'times']
# fmt: on


class GraphNodes(BaseModel):
    pos: PointArray
    """ Node positions in 2D space. Each node is represented by a point (x, y). """

    label: list[str] | Literal["index"] | None = None
    """ Optional list of node labels. If provided, each node will be labeled with the corresponding string. If not provided, no labels will be displayed."""

    # Parameters
    symbol: Symbol | list[Symbol] = "circle"
    """ Symbol used to represent nodes. Can be a single symbol for all nodes or a list of symbols for each node."""

    color: DiscreteColorScale = Field(default_factory=DiscreteColorScale.default)
    """ Color scale for the node colors. Can be a single color for all nodes or a mapping of node indices to colors."""

    stroke_color: DiscreteColorScale = Field(default_factory=lambda: DiscreteColorScale.parse("white"))
    """ Color scale for the node stroke colors. Can be a single color for all nodes or a mapping of node indices to colors."""

    size: float | list[float] = 7.0
    """ Size of the nodes in pixels."""

    line_width: float = 1.0
    """ Width of the node strokes in pixels."""

    highlighted: list[int] | None = None
    """ Optional list of indices of highlighted nodes. """

    @command("onPulseHighlight")
    def pulse_highlight(self, nodes: list[int], timeout: float = 1.0) -> None:
        """Pulse the highlight of the specified edges.

        Parameters
        ----------
            nodes (list[int]):
                List of indices of the nodes to highlight.
            timeout (float):
                Time in seconds for which the highlight will be visible.
        """


class GraphEdges(BaseModel):
    adj_list: IntPairArray
    """ List of edges, where each edge is represented by a pair of node indices."""

    curve: list[IntPointArray] | None = None
    """ Optional list of edge curves, where each curve is represented by a sequence of pixels."""

    bspline: Sequence[BSpline | Sequence[tuple[BSpline, str | None]]] | None = None
    """ Optional list of edge paths, where each path is represented by a B-spline curve.
        Alternatively, an edge path can be represented by a sequence of pairs composed of a B-spline curve and a string specifying the dash pattern (e.g., "5 2" for a dashed line with 5 pixels on and 2 pixels off, "none" for a solid line). This allows part of the edge to be dashed and part to be solid.
        """

    label: list[str] | Literal["index"] | None = None
    """ Optional list of edge labels. If provided, each edge will be labeled with the corresponding string. If not provided, no labels will be displayed."""

    mode: Literal["line", "bspline", "curve", "auto"] = "auto"
    """ Mode of rendering the graph. Can be 'line' for straight lines in between nodes, 'bspline' for B-spline curves, or 'curves' for pixel-based curves."""

    color: DiscreteColorScale = Field(default_factory=DiscreteColorScale.default)
    """ Color scale for edge colors. Can be a single color for all edges or a mapping of edge indices to colors."""

    line_width: float | list[float] = 2.5
    """ Width of the edges in pixels. Can be a single width for all edges or a list of widths for each edge."""

    mid_arrow: Literal[-1, 0, 1] | list[Literal[-1, 0, 1]] = 0
    """ If mid_arrow is not null, a chevron arrow will be drawn at the middle of the edge. 1 for forward, -1 for backward, 0 for no arrow. Can be a single value for all edges or a list of values for each edge."""

    highlighted: list[int] | None = None
    """ Optional list of indices of highlighted edges. """

    @command("onPulseHighlight")
    def pulse(self, edges: list[int], timeout: float = 1.8) -> None:
        """Pulse the highlight of the specified edges.

        Parameters
        ----------
            edges (list[int]):
                List of indices of the edges to highlight.
            timeout (float):
                Time in seconds for which the highlight will be visible.
        """

    def set(
        self,
        adj_list: IntPairArray,
        curve: list[IntPointArray] | None | EllipsisType = ...,
        bspline: list[BSpline | list[tuple[BSpline, str | None]]] | None | EllipsisType = ...,
    ) -> Self:
        """Set the edges of the graph.

        Parameters
        ----------
            adj_list (IntPairArray):
                List of edges, where each edge is represented by a pair of node indices.
            curves (list[IntPointArray] | None):
                Optional list of edge curves, where each curve is represented by a sequence of pixels.
            paths (list[BSpline | list[tuple[BSpline, str]]] | None):
                Optional list of edge paths, where each path is represented by a B-spline curve or a sequence of pairs composed of a B-spline curve and a string specifying the dash pattern.

        Returns
        -------
            The updated GraphEdges instance.
        """
        if curve is ...:
            curve = self.curve
            if curve is not None and len(curve) != len(adj_list):
                curve = None
        if bspline is ...:
            bspline = self.bspline
            if bspline is not None and len(bspline) != len(adj_list):
                bspline = None
        line_width = self.line_width

        self.curve = None
        self.bspline = None
        self.line_width = line_width

        self.adj_list = adj_list
        self.curve = curve
        self.bspline = bspline
        self.line_width = line_width
        return self

    @model_validator(mode="after")
    def _validate_lengths(self) -> Self:
        n_edges = len(self.adj_list)
        msg_template = f"Length of '%s' (%d) must match length of 'adj_list' ({n_edges})."
        if self.curve is not None and len(self.curve) != n_edges:
            raise ValueError(msg_template % ("curves", len(self.curve)))
        if self.bspline is not None and len(self.bspline) != n_edges:
            raise ValueError(msg_template % ("paths", len(self.bspline)))
        if isinstance(self.line_width, list) and len(self.line_width) != n_edges:
            raise ValueError(msg_template % ("line_width", len(self.line_width)))
        return self


class GraphLayer(BaseLayer2D, layer_type="Graph"):
    nodes: GraphNodes
    edges: GraphEdges

    only_highlight: bool = False

    Nodes: ClassVar[type[GraphNodes]] = GraphNodes
    Edges: ClassVar[type[GraphEdges]] = GraphEdges

    @computed_field("nodes.pos", "nodes.curve", "nodes.bspline")
    @property
    def bbox(self) -> IntRect:
        with watch("GraphLayer.bbox()"):
            pts: list[np.ndarray] = []
            if self.nodes.pos is not None and len(self.nodes.pos) > 0:
                pts.append(self.nodes.pos.view(np.ndarray))
            if self.edges.curve is not None:
                pts.extend(c.view(np.ndarray) for c in self.edges.curve if len(c) > 0)
            if self.edges.bspline is not None:
                for item in self.edges.bspline:
                    if isinstance(item, Sequence) and not isinstance(item, np.ndarray):
                        pts.extend(b.view(np.ndarray).reshape(-1, 2) for b, _ in item if len(b) > 0)
                    elif len(item) > 0:
                        pts.append(item.view(np.ndarray).reshape(-1, 2))
            if not pts:
                return IntRect.empty()
            all_pts = np.concatenate(pts, axis=0)
            return IntRect.bounding_box(all_pts)
