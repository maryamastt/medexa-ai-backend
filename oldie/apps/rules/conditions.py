"""
apps/rules/conditions.py

Restricted-AST condition evaluator — Medexa LLD §3.3.10 (p.42, RuleVersion
condition/definition), SOW WP-105 (deterministic rule matching).

Rule.condition / RuleVersion.condition / AdmissionRule.condition each hold a
short boolean expression, stored as plain text in Postgres, e.g.:

    diagnosis_code not in ["M54.5", "M54.16"] and documents.imaging_report == null

That text is data written by a human rule author or minted by WP-106's
learned-rule pipeline — not code we wrote and reviewed ourselves. Handing it
to Python's eval() would mean anyone who can insert a row into the `rule`
table can run arbitrary Python on this server. evaluate_condition() instead
parses it with Python's own `ast` module and walks the resulting tree by
hand, allowing only the exact node types a boolean gating expression needs
(comparisons, and/or/not, in/not in, literals, dotted field lookups) and
rejecting everything else — function calls, imports, comprehensions, real
attribute access — before a single operator ever runs.
"""
from __future__ import annotations

import ast
import operator
from collections.abc import Mapping
from typing import Any


class ConditionError(Exception):
    """
    Base class for every error evaluate_condition() raises. Catch this one
    type in matching.py/evaluation.py to handle any condition problem
    without caring which of the three specific kinds below it was.
    """


class ConditionSyntaxError(ConditionError):
    """
    The condition string isn't valid enough Python to parse at all, or uses
    a Python construct this evaluator has no case for. Almost always a typo
    by whoever authored the rule — safe to surface directly to them.
    """


class ConditionSecurityError(ConditionError):
    """
    The condition parsed into a valid Python expression, but contains a node
    type deliberately left off the allowlist — a function call, an import, a
    lambda. Kept separate from ConditionSyntaxError because a spike in this
    specific error is worth a security alert, not just a rule-authoring
    warning: valid-Python-but-forbidden is what a probing attempt looks
    like, a typo is not.
    """


class ConditionEvaluationError(ConditionError):
    """
    The condition is well-formed and every node is on the allowlist, but it
    names a field the supplied context doesn't have — e.g. patient.age when
    context has no "patient" key at all. Means the rule text and whatever
    built the context (selectors.py) have drifted apart.
    """

_LOOKUP_NODES = (ast.Name, ast.Attribute)


def _reject_dunder(name: str) -> str:
    """
    Refuse any path segment that looks like a Python internal.

    _lookup() below is already safe against these — it walks dict keys and
    never calls getattr(), so `age.__class__` resolves to
    context["age"]["__class__"] and simply is not there. This is the second
    layer, and it buys two things the first cannot. A rule naming __class__ or
    __globals__ is rejected before it can ever be stored, instead of being
    accepted at authoring time and then failing on every case forever. And it
    surfaces as ConditionSecurityError — the error worth alerting on — rather
    than as a ConditionEvaluationError lost among ordinary missing-field noise.

    No legitimate evaluation-context key is named __anything__, so nothing real
    is lost.
    """
    if name.startswith("__") and name.endswith("__"):
        raise ConditionSecurityError(
            f"'{name}' is a Python internal, not an allowed field name"
        )
    return name


def _dotted_path(node: ast.AST) -> list[str]:
    """
    Turn a chain of ast.Name / ast.Attribute nodes into a plain list of
    strings — the parsed form of `documents.imaging_report` becomes
    ["documents", "imaging_report"]. Pure bookkeeping over the syntax tree;
    never touches a real Python object.
    """
    if isinstance(node, ast.Name):
        return [_reject_dunder(node.id)]
    if isinstance(node, ast.Attribute):
        return _dotted_path(node.value) + [_reject_dunder(node.attr)]
    raise ConditionSecurityError(f"{ast.dump(node)} is not a plain field reference")


def _lookup(path: list[str], context: Mapping[str, Any]) -> Any:
    """
    Walk a dotted path like ["documents", "imaging_report"] against nested
    dict-like context, one key at a time. A dictionary __getitem__, never
    getattr() on a live Python object — so there is no __class__ or
    __globals__ to reach even if a condition tried to name one.
    """
    value: Any = context
    walked: list[str] = []
    for key in path:
        if not isinstance(value, Mapping):
            raise ConditionEvaluationError(
                f"'{'.'.join(walked)}' is {type(value).__name__}, not a mapping"
            )
        if key not in value:
            raise ConditionEvaluationError(
                f"'{'.'.join(walked + [key])}' is not in the evaluation context"
            )
        value = value[key]
        walked.append(key)
    return value


_COMPARE_OPS: dict[type[ast.cmpop], Any] = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
    ast.In: lambda a, b: a in b,
    ast.NotIn: lambda a, b: a not in b,
}


def _eval_node(node: ast.AST, context: Mapping[str, Any]) -> Any:
    """
    The heart of the evaluator: turn one parsed AST node into a real Python
    value, by pattern-matching on its type. Every branch either returns a
    value or raises — there is no default case that silently does nothing,
    because a condition that quietly falls back to some default value is
    worse than one that fails loudly. Boolean logic (and, or, not) is added
    to this same function in the next part.
    """
    if isinstance(node, ast.Constant):
        return node.value

    if isinstance(node, _LOOKUP_NODES):
        return _lookup(_dotted_path(node), context)

    if isinstance(node, (ast.List, ast.Tuple)):
        return [_eval_node(element, context) for element in node.elts]

    if isinstance(node, ast.Compare):
        left = _eval_node(node.left, context)
        for op, comparator in zip(node.ops, node.comparators):
            op_type = type(op)
            if op_type not in _COMPARE_OPS:
                raise ConditionSecurityError(f"{op_type.__name__} is not an allowed comparison")
            right = _eval_node(comparator, context)
            if not _COMPARE_OPS[op_type](left, right):
                return False
            left = right
        return True

    if isinstance(node, ast.BoolOp):
        values = (_eval_node(value, context) for value in node.values)
        if isinstance(node.op, ast.And):
            return all(values)
        if isinstance(node.op, ast.Or):
            return any(values)
        raise ConditionSecurityError(f"{type(node.op).__name__} is not an allowed boolean operator")

    if isinstance(node, ast.UnaryOp):
        if isinstance(node.op, ast.Not):
            return not _eval_node(node.operand, context)
        raise ConditionSecurityError(f"{type(node.op).__name__} is not an allowed unary operator")

    raise ConditionSecurityError(
        f"{type(node).__name__} is not an allowed condition construct"
    )


def evaluate_condition(condition: str, context: Mapping[str, Any]) -> bool:
    """
    Public entry point — LLD §3.3.10, SOW WP-105. Parses `condition` (e.g.
    Rule.condition, a RuleVersion.condition snapshot, or AdmissionRule.condition)
    and evaluates it against `context`, returning True/False. Never executes
    the condition text as real Python — see the module docstring.

    An empty condition is always True: AdmissionRule.condition (and some
    RuleVersion rows) allow a blank string, meaning "no extra boolean gate
    beyond scope/payer/workflow_step matching" — the rule always applies
    once matching.py has already selected it on those fields.
    """
    condition = condition.strip()
    if not condition:
        return True

    try:
        tree = ast.parse(condition, mode="eval")
    except SyntaxError as exc:
        raise ConditionSyntaxError(f"cannot parse condition: {exc}") from exc

    result = _eval_node(tree.body, context)
    return bool(result)

_ALLOWED_NODES: tuple[type[ast.AST], ...] = (
    ast.Expression,
    ast.Constant,
    ast.Name,
    ast.Attribute,
    ast.List,
    ast.Tuple,
    ast.Load,
    ast.Compare,
    ast.BoolOp,
    ast.And,
    ast.Or,
    ast.UnaryOp,
    ast.Not,
) + tuple(_COMPARE_OPS)


def validate_condition(condition: str) -> None:
    """
    Static safety check on condition text — returns silently or raises.

    Needed because evaluate_condition() is NOT a validator. Evaluation
    short-circuits: `and` stops at the first false operand, `or` at the first
    true one. So in

        1 == 2 and __import__("os").system("rm -rf /")

    the left side is false, all() stops, and the Call node is never visited —
    evaluate_condition() would raise nothing at all and the text would look
    safe. Short-circuiting is correct for evaluation (a branch that was never
    needed should not error over a missing field) and wrong for validation.

    So this walks EVERY node in the tree, unconditionally, and evaluates none
    of them. ast.walk() visits the whole tree breadth-first, which is exactly
    the exhaustive traversal the allowlist needs to mean anything.

    Called at authoring time — once per rule, by learned.py before a WP-106
    rule is stored and by services.py before a hand-written rule is published.
    Never on the hot path.
    """
    condition = condition.strip()
    if not condition:
        return

    try:
        tree = ast.parse(condition, mode="eval")
    except SyntaxError as exc:
        raise ConditionSyntaxError(f"cannot parse condition: {exc}") from exc

    for node in ast.walk(tree):
        if not isinstance(node, _ALLOWED_NODES):
            raise ConditionSecurityError(
                f"{type(node).__name__} is not an allowed condition construct"
            )
        # Both Name and Attribute, not just Attribute: a bare `__globals__` is
        # an ast.Name, so checking only attribute chains would let it through.
        if isinstance(node, _LOOKUP_NODES):
            _dotted_path(node)
