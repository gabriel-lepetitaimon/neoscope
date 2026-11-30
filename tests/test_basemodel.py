from __future__ import annotations

import functools
from copy import copy, deepcopy
from typing import Any

import pytest
from pydantic import Field, PrivateAttr

from neoscope.base.base_model import BaseModel, command, computed_field, event, event_subscribe, is_deleted

# ---------------------------------------------------------------------------
# Modèles de test
# ---------------------------------------------------------------------------


class LeafModel(BaseModel):
    value: int = 1
    label: str = "init"
    items: list[int] = Field(default_factory=lambda: [1, 2])
    internal_events: list[tuple[tuple[Any, ...], dict[str, Any]]] = Field(default_factory=list)

    @event("ping")
    def _on_ping(self, x: int, *, flag: bool = False) -> None:
        self.internal_events.append(((x,), {"flag": flag}))

    @event_subscribe("ping")
    def on_ping(self, x: int, *, flag: bool = False) -> None: ...

    @command()
    def reset(self, value: int = 0) -> int:
        self.value = value
        return value


class BranchModel(BaseModel):
    leaf: LeafModel = LeafModel()
    scale: float = 2.0

    @computed_field("leaf.value", "scale")
    @property
    def scaled_value(self) -> float:
        return self.leaf.value * self.scale

    @computed_field("leaf.value")
    @functools.cached_property
    def parity(self) -> str:
        return "even" if self.leaf.value % 2 == 0 else "odd"


class RootRecorderModel(BaseModel):
    branch: BranchModel = BranchModel()
    children: dict[str, LeafModel] = Field(default_factory=dict)
    tag: str = "root"

    _changes: list[tuple[str, Any]] = PrivateAttr(default_factory=list)
    _commands: list[tuple[str, list[Any]]] = PrivateAttr(default_factory=list)

    @property
    def changes(self) -> list[tuple[str, Any]]:
        return self._changes

    @property
    def commands(self) -> list[tuple[str, list[Any]]]:
        return self._commands

    def _notify_change(self, field: str, value: Any) -> None:
        self._changes.append((field, value))
        super()._notify_change(field, value)

    def _notify_command(self, cmd_name: str, args: list[Any]) -> None:
        self._commands.append((cmd_name, args))
        super()._notify_command(cmd_name, args)

    @computed_field("branch.scaled_value")
    @property
    def double_scaled(self) -> float:
        return self.branch.scaled_value * 2.0


# ---------------------------------------------------------------------------
# Tests : Hiérarchie & propagation des mutations
# ---------------------------------------------------------------------------


def test_parent_hierarchy_and_root_parent() -> None:
    root = RootRecorderModel()
    assert root.root_parent() is root
    assert root.branch.root_parent() is root
    assert root.branch.leaf.root_parent() is root
    c = copy(root)
    assert c.root_parent() is c and c is not root


def test_setattr_propagates_changes_and_skips_identical_identity() -> None:
    root = RootRecorderModel()
    root.changes.clear()

    # Même référence d'objet -> aucune notification
    same_tag = root.tag
    root.tag = same_tag
    assert root.changes == []

    # Nouvelle valeur sur un sous-modèle -> chemin complet propagé
    root.branch.leaf.label = "updated"
    assert root.changes == [("branch.leaf.label", "updated")]


def test_reassignment_rebinds_new_child_parent() -> None:
    root = RootRecorderModel()
    new_leaf = LeafModel(value=10)
    root.branch.leaf = new_leaf
    root.changes.clear()

    new_leaf.value = 42
    paths = [path for path, _ in root.changes]
    assert "branch.leaf.value" in paths


def test_mutate_and_notify_field_changed() -> None:
    root = RootRecorderModel()
    root.changes.clear()

    with root.branch.leaf.mutate("items") as items:
        items.append(3)

    assert root.branch.leaf.items == [1, 2, 3]
    assert root.changes == [("branch.leaf.items", [1, 2, 3])]

    # Un champ inexistant ne notifie rien
    root.changes.clear()
    root.notify_field_changed("unknown_field")
    assert root.changes == []


# ---------------------------------------------------------------------------
# Tests : @computed_field (simples, cachés, imbriqués, en cascade)
# ---------------------------------------------------------------------------


def test_computed_field_nested_dependency_and_cascade() -> None:
    root = RootRecorderModel()
    # Initialiser la propriété cachée
    assert root.branch.parity == "odd"
    root.changes.clear()

    # 1 -> 2 : change value, scaled_value, parity (odd -> even), et double_scaled (cascade)
    root.branch.leaf.value = 2
    assert root.changes == [
        ("branch.leaf.value", 2),
        ("branch.scaled_value", 4.0),
        ("double_scaled", 8.0),
        ("branch.parity", "even"),
    ]


def test_cached_computed_field_suppresses_notification_when_value_unchanged() -> None:
    root = RootRecorderModel()
    assert root.branch.parity == "odd"
    root.changes.clear()

    # 1 -> 3 : parity reste "odd", donc aucune notification pour "branch.parity"
    root.branch.leaf.value = 3
    changed_paths = [path for path, _ in root.changes]
    assert "branch.leaf.value" in changed_paths
    assert "branch.scaled_value" in changed_paths
    assert "double_scaled" in changed_paths
    assert "branch.parity" not in changed_paths


class NestedDictModel(BaseModel):
    branches: dict[str, BranchModel] = Field(default_factory=dict)


def test_copy_and_deepcopy_rebind_hierarchy() -> None:
    root = RootRecorderModel()
    root.changes.clear()

    # 1. Copie superficielle : la racine et ses enfants directs pointent vers le clone
    shallow = copy(root)
    assert shallow is not root
    assert shallow.root_parent() is shallow
    assert shallow.branch.root_parent() is shallow
    assert shallow.branch.leaf.parent() is shallow.branch
    assert shallow.branch.leaf.root_parent() is shallow
    # L'original reste intact
    assert root.branch.root_parent() is root

    # 2. Copie profonde : tout le sous-arbre est indépendant et pointe vers `deep`
    deep = deepcopy(root)
    assert deep is not root
    assert deep.branch is not root.branch
    assert deep.branch.leaf is not root.branch.leaf
    assert deep.branch.leaf.parent() is deep.branch
    assert deep.branch.leaf.root_parent() is deep

    deep.changes.clear()
    deep.branch.leaf.value = 99
    assert ("branch.leaf.value", 99) in deep.changes
    assert root.changes == []


# ---------------------------------------------------------------------------
# Tests : _WatchedDict
# ---------------------------------------------------------------------------


def test_watched_dict_operations() -> None:
    root = RootRecorderModel()
    root.changes.clear()

    # Ajout via dict brut -> validé en LeafModel et lié au parent
    root.children["a"] = {"value": 5}  # type: ignore[assignment]
    assert isinstance(root.children["a"], LeafModel)
    assert root.children["a"].root_parent() is root
    assert root.changes[-1][0] == "children.a"

    # Mutation d'un enfant dans le dict
    root.changes.clear()
    root.children["a"].value = 9
    assert root.changes == [("children.a.value", 9)]

    # update, pop, del, clear
    root.changes.clear()
    root.children.update({"b": LeafModel(value=7)})
    assert root.changes[-1][0] == "children.b"

    popped = root.children.pop("a")
    assert popped.value == 9
    assert root.changes[-1][0] == "children.a"
    assert is_deleted(root.changes[-1][1])

    # pop d'une clé absente ne notifie rien
    count_before = len(root.changes)
    assert root.children.pop("missing", None) is None
    assert len(root.changes) == count_before

    root.children.clear()
    assert root.changes[-1][0] == "children.b"
    assert is_deleted(root.changes[-1][1])


def test_watched_dict_rebinds_nested_submodels() -> None:
    model = NestedDictModel()
    # Insertion d'un BranchModel (qui contient un LeafModel) via un dict brut
    model.branches["b1"] = {"scale": 3.0, "leaf": {"value": 8}}  # type: ignore[assignment]

    branch = model.branches["b1"]
    assert isinstance(branch, BranchModel)
    assert branch.root_parent() is model
    assert branch.leaf.root_parent() is model

    # Vérifie que la propagation remonte bien le chemin complet `branches.b1.leaf.value`
    paths: list[str] = []
    orig_notify = model._notify_change

    def record(field: str, value: Any) -> None:
        paths.append(field)
        orig_notify(field, value)

    object.__setattr__(model, "_notify_change", record)
    branch.leaf.value = 12
    assert paths == ["branches.b1.leaf.value", "branches.b1.scaled_value", "branches.b1.parity"]


# ---------------------------------------------------------------------------
# Tests : @command & routage @event / @event_subscribe
# ---------------------------------------------------------------------------


def test_command_propagation_and_serialization() -> None:
    root = RootRecorderModel()
    root.changes.clear()

    ret = root.branch.leaf.reset(7)
    assert ret == 7
    assert root.branch.leaf.value == 7
    assert root.commands == [("branch.leaf.reset", [7])]


def test_event_dispatch_and_subscription_lifecycle() -> None:
    root = RootRecorderModel()
    root.children["c1"] = LeafModel()

    received: list[tuple[int, bool]] = []
    sub = root.children["c1"].on_ping(lambda x, *, flag=False: received.append((x, flag)))

    root._dispatch_event("children.c1.ping", args=(42,), kwargs={"flag": True})
    assert root.children["c1"].internal_events == [((42,), {"flag": True})]
    assert received == [(42, True)]

    # Après unsubscribe, le listener externe n'est plus appelé
    sub.unsubscribe()
    root._dispatch_event("children.c1.ping", args=(99,))
    assert len(received) == 1
    assert len(root.children["c1"].internal_events) == 2

    # _clear_event_handlers vide tous les listeners de l'arbre
    root.branch.leaf.on_ping(lambda x, *, flag=False: received.append((x, flag)))
    root._clear_event_handlers()
    root._dispatch_event("branch.leaf.ping", args=(1,))
    assert len(received) == 1


# ---------------------------------------------------------------------------
# Tests : Sérialisation (serialize_field, dump_flat_json) & preload
# ---------------------------------------------------------------------------


def test_serialize_field_and_dump_flat_json() -> None:
    root = RootRecorderModel()
    root.children["k1"] = LeafModel(value=12, label="item1")

    assert root.serialize_field("branch.leaf.value") == 1
    assert root.serialize_field(["branch", "scaled_value"]) == 2.0

    flat = root.dump_flat_json()
    assert flat["tag"] == "root"
    assert flat["branch.leaf.value"] == 1
    assert flat["branch.scaled_value"] == 2.0
    assert flat["double_scaled"] == 4.0
    assert flat["children.k1.value"] == 12
    assert flat["children.k1.label"] == "item1"


def test_preload_errors_and_none() -> None:
    leaf = LeafModel()
    assert leaf.preload("value", None) is None

    with pytest.raises(AttributeError):
        leaf.preload("non_existent", 123)

    with pytest.raises(TypeError):
        leaf.preload("value", 123)
