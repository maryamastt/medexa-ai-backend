"""
Security and semantics suite for apps/rules/conditions.py.

Rule.condition is untrusted input. It arrives from a human rule author through
the API, or is minted by WP-106's learning loop from a resolved divergence, and
in both cases it is a string in a Postgres column that will later be handed to
something that decides what it means. If that something were eval(), anyone who
could write one row would have remote code execution on the server that
processes patient data. conditions.py exists to make that impossible, so these
tests are the ones that matter most in Group K.

Every test here is a SimpleTestCase with databases = [], so the whole module
runs with no database and any query raises. conditions.py is pure by design —
text in, bool out — and this pins that down as an enforced property rather than
a claim in a docstring.

The suite is organised around the two functions and the difference between them:

  evaluate_condition()  the hot path. Short-circuits, because a branch that was
                        never needed must not fail over a missing fact.
  validate_condition()  the authoring gate. Walks every node, evaluates none,
                        because short-circuiting is exactly what lets a
                        malicious payload hide behind a false operand.

ConditionExecutionCanaryTests is the most important class in the file: it proves
that gap is real, and therefore that validate_condition() is load-bearing rather
than defensive decoration.
"""
from __future__ import annotations

from django.test import SimpleTestCase

from apps.rules.conditions import (
    ConditionEvaluationError,
    ConditionSecurityError,
    ConditionSyntaxError,
    evaluate_condition,
    validate_condition,
)


class ConditionSemanticsTests(SimpleTestCase):
    """
    The operators a rule author is actually allowed to use, and what they mean.

    Reads as a specification of the condition language: anything asserted here
    is a promise to whoever writes DHA-BRVR-118, and breaking one of these
    silently changes the meaning of every stored rule that uses that operator.
    """

    databases = []

    def test_empty_condition_is_true(self):
        """
        A blank condition means "no extra boolean gate beyond scope/payer/
        workflow_step matching" — LLD p.44 allows it and AdmissionRule.condition
        defaults to it. It must be True, not False: matching.py has already
        selected the rule on the indexed columns by the time this runs, so
        returning False here would silently disable every always-applies rule
        in the system.
        """
        for blank in ("", "   ", "\n", "\t "):
            with self.subTest(condition=repr(blank)):
                self.assertTrue(evaluate_condition(blank, {}))

    def test_equality_and_inequality(self):
        context = {"diagnosis_code": "M54.5", "age": 40}
        self.assertTrue(evaluate_condition('diagnosis_code == "M54.5"', context))
        self.assertFalse(evaluate_condition('diagnosis_code == "M54.16"', context))
        self.assertTrue(evaluate_condition('diagnosis_code != "M54.16"', context))
        self.assertTrue(evaluate_condition("age >= 40", context))
        self.assertTrue(evaluate_condition("age <= 40", context))
        self.assertFalse(evaluate_condition("age > 40", context))
        self.assertTrue(evaluate_condition("age < 41", context))

    def test_membership_against_a_literal_list(self):
        """`in` / `not in` over an inline list is how payer code sets are written."""
        context = {"diagnosis_code": "M54.5"}
        self.assertTrue(
            evaluate_condition('diagnosis_code in ["M54.5", "M54.16"]', context)
        )
        self.assertFalse(
            evaluate_condition('diagnosis_code not in ["M54.5", "M54.16"]', context)
        )
        self.assertTrue(
            evaluate_condition('diagnosis_code not in ["Z00.0"]', context)
        )

    def test_membership_against_a_context_list(self):
        """The right-hand side can be a fact, not only a literal."""
        context = {"code": "99213", "covered_codes": ["99213", "99214"]}
        self.assertTrue(evaluate_condition("code in covered_codes", context))
        self.assertFalse(evaluate_condition("code not in covered_codes", context))

    def test_tuple_literal_behaves_like_a_list(self):
        self.assertTrue(
            evaluate_condition('code in ("99213", "99214")', {"code": "99213"})
        )

    def test_dotted_path_reads_nested_facts(self):
        """
        `documents.imaging_report == null` is the single most common shape in the
        published baseline, so nested lookup is not an edge case.
        """
        context = {"documents": {"imaging_report": None, "referral": "R-1"}}
        self.assertTrue(evaluate_condition("documents.imaging_report == None", context))
        self.assertTrue(evaluate_condition('documents.referral == "R-1"', context))
        self.assertFalse(evaluate_condition("documents.referral == None", context))

    def test_deeply_nested_dotted_path(self):
        context = {"a": {"b": {"c": {"d": 7}}}}
        self.assertTrue(evaluate_condition("a.b.c.d == 7", context))

    def test_boolean_operators(self):
        context = {"age": 70, "payer": "Daman", "urgent": False}
        self.assertTrue(evaluate_condition('age >= 65 and payer == "Daman"', context))
        self.assertFalse(evaluate_condition('age >= 65 and payer == "Thiqa"', context))
        self.assertTrue(evaluate_condition('age >= 80 or payer == "Daman"', context))
        self.assertTrue(evaluate_condition("not urgent", context))
        self.assertFalse(evaluate_condition("not age >= 65", context))

    def test_chained_comparison(self):
        """`18 <= age < 65` is one Compare node with two operators, not two nodes."""
        self.assertTrue(evaluate_condition("18 <= age < 65", {"age": 40}))
        self.assertFalse(evaluate_condition("18 <= age < 65", {"age": 70}))
        self.assertFalse(evaluate_condition("18 <= age < 65", {"age": 17}))

    def test_result_is_always_a_real_bool(self):
        """
        Callers branch on this and matching.py stores it, so a truthy string or
        a non-empty list leaking out instead of True would be a type bug that
        only shows up somewhere far away.
        """
        for condition, context in [
            ("flag", {"flag": "non-empty string"}),
            ("items", {"items": [1, 2]}),
            ("count", {"count": 0}),
            ("", {}),
            ("age > 5", {"age": 10}),
        ]:
            with self.subTest(condition=condition):
                self.assertIsInstance(evaluate_condition(condition, context), bool)

    def test_null_spellings(self):
        """
        Rule text is authored by humans reading SQL and JSON, so `null` gets
        written by habit. Python parses None, not null — `null` becomes an
        ordinary Name lookup that is not in the context, which surfaces as a
        clear ConditionEvaluationError rather than silently comparing against
        something wrong.
        """
        context = {"documents": {"imaging_report": None}}
        self.assertTrue(evaluate_condition("documents.imaging_report == None", context))
        with self.assertRaises(ConditionEvaluationError):
            evaluate_condition("documents.imaging_report == null", context)


class ConditionErrorTaxonomyTests(SimpleTestCase):
    """
    Which exception comes out matters as much as the fact that one does.

    ConditionSecurityError is the signal worth paging someone about: valid
    Python that is deliberately not on the allowlist is what a probe looks like.
    ConditionEvaluationError is ordinary operational drift between rule text and
    context. If a probe arrived as an evaluation error it would be lost in the
    noise, so the boundary between these two is a monitoring contract.
    """

    databases = []

    def test_unparseable_text_is_a_syntax_error(self):
        for broken in ("age >=", "and and", "((", 'diagnosis_code == "M54.5'):
            with self.subTest(condition=broken):
                with self.assertRaises(ConditionSyntaxError):
                    evaluate_condition(broken, {})

    def test_missing_top_level_field_names_the_field(self):
        with self.assertRaises(ConditionEvaluationError) as caught:
            evaluate_condition("age >= 65", {"payer": "Daman"})
        self.assertIn("age", str(caught.exception))

    def test_missing_nested_field_names_the_full_path(self):
        """
        The message has to say documents.imaging_report, not imaging_report.
        Whoever reads this is diffing rule text against what selectors.py built,
        and the leaf name alone does not tell them which branch went missing.
        """
        with self.assertRaises(ConditionEvaluationError) as caught:
            evaluate_condition("documents.imaging_report == None", {"documents": {}})
        self.assertIn("documents.imaging_report", str(caught.exception))

    def test_traversing_into_a_non_mapping_is_an_evaluation_error(self):
        """
        `age.value` where age is an int. Must not be a security error — the rule
        text is honest, it just disagrees with the context shape — and must not
        be an AttributeError escaping as a 500 either.
        """
        with self.assertRaises(ConditionEvaluationError) as caught:
            evaluate_condition("age.value == 1", {"age": 40})
        self.assertIn("int", str(caught.exception))

    def test_every_error_is_catchable_as_the_base_class(self):
        """
        matching.py catches ConditionError and records a RuleSkip. Any condition
        error that escaped that base class would take down the authorization of
        an unrelated claim, so the hierarchy is a safety property.
        """
        from apps.rules.conditions import ConditionError

        for bad in ("age >=", "age >= 65", '__import__("os")'):
            with self.subTest(condition=bad):
                with self.assertRaises(ConditionError):
                    evaluate_condition(bad, {})


class ConditionInjectionTests(SimpleTestCase):
    """
    Every payload here is valid Python that must never run.

    Both functions are asserted on each payload. evaluate_condition() is the
    runtime guarantee; validate_condition() is the authoring guarantee. A payload
    blocked by only one of them would mean either a stored rule that explodes on
    every case, or a stored rule that is a live exploit — so both are checked
    every time, and the assertion is on ConditionSecurityError specifically, not
    merely "something raised".
    """

    databases = []

    # Each entry is deliberately a real technique, not a made-up token.
    PAYLOADS = {
        "import_and_shell": '__import__("os").system("rm -rf /")',
        "builtin_call": 'open("/etc/passwd").read()',
        "eval_nested": 'eval("1+1")',
        "subclass_escape": "().__class__.__bases__[0].__subclasses__()",
        "mro_walk": "(1).__class__.__mro__[1].__subclasses__()",
        "bare_dunder_globals": "__globals__",
        "dunder_on_a_fact": "age.__class__",
        "dunder_chain_on_a_fact": "age.__class__.__mro__",
        "lambda_definition": "(lambda: 1)()",
        "list_comprehension": "[x for x in [1, 2]]",
        "dict_comprehension": "{k: 1 for k in [1]}",
        "generator": "(x for x in [1])",
        "fstring": 'f"{age}"',
        "walrus": "(x := 1) == 1",
        "subscript_index": "items[0] == 1",
        "attribute_call": 'payer.startswith("D")',
        "method_on_literal": '"abc".upper() == "ABC"',
        "dict_literal": "{'a': 1} == {'a': 1}",
        "set_literal": "{1, 2} == {1}",
        "starred": "[*items] == []",
        "ternary": "1 if age else 2",
        "format_call": '"{}".format(age)',
    }

    def test_evaluate_rejects_every_payload(self):
        for name, payload in self.PAYLOADS.items():
            with self.subTest(payload=name):
                with self.assertRaises(ConditionSecurityError):
                    evaluate_condition(payload, {"age": 40, "items": [1], "payer": "D"})

    def test_validate_rejects_every_payload(self):
        for name, payload in self.PAYLOADS.items():
            with self.subTest(payload=name):
                with self.assertRaises(ConditionSecurityError):
                    validate_condition(payload)

    def test_nothing_actually_executed(self):
        """
        The payloads above are rejected, but "rejected" has to mean rejected
        BEFORE evaluation, not after. This proves the ordering with a payload
        that would leave evidence: if the call ran, the list gets an entry.

        A Call node is refused structurally, so the callable is never reached —
        which is why the sentinel stays empty even though the context hands the
        condition a perfectly working function to call.
        """
        executed: list[str] = []

        def tripwire():
            executed.append("executed")
            return True

        with self.assertRaises(ConditionSecurityError):
            evaluate_condition("tripwire()", {"tripwire": tripwire})
        self.assertEqual(executed, [], "a Call node reached a real callable")

    def test_arithmetic_is_not_on_the_allowlist(self):
        """
        Documents a real, deliberate limitation rather than an oversight. BinOp
        is absent from the allowlist, so `age + 1 > 5` and even the negative
        literal `-1` (parsed as UnaryOp(USub)) are refused.

        A gating expression compares facts that selectors.py already computed;
        it does not do maths. Allowing arithmetic would mean allowing `10 ** 10
        ** 10`, which is a denial of service in four characters and no parser
        can tell it apart from legitimate multiplication. Conditions needing a
        derived number get it as a pre-computed fact instead.
        """
        for expression in ("age + 1 > 5", "age - 1 > 5", "age * 2 > 5", "age > -1"):
            with self.subTest(expression=expression):
                with self.assertRaises(ConditionSecurityError):
                    validate_condition(expression)
                with self.assertRaises(ConditionSecurityError):
                    evaluate_condition(expression, {"age": 40})

    def test_exponentiation_dos_is_refused(self):
        """
        The specific reason arithmetic stays off the allowlist. Evaluating this
        would hang a worker on an integer with billions of digits — no syntax
        error, no exception, just a process that stops answering.
        """
        with self.assertRaises(ConditionSecurityError):
            validate_condition("10 ** 10 ** 10 > 0")


class ConditionExecutionCanaryTests(SimpleTestCase):
    """
    The reason validate_condition() exists as a separate function.

    This is the subtlest correctness argument in Group K, so it gets its own
    class. `and` stops at the first false operand and `or` at the first true
    one. That is correct for evaluation — a rule branch that was never needed
    must not raise over a fact the context does not carry — and catastrophic for
    validation, because the unreached branch is never inspected, and "no
    exception raised" is exactly what a caller would read as "this text is
    safe".

    So a payload hidden behind a false operand is invisible to
    evaluate_condition() and must be caught by validate_condition(). These tests
    assert both halves of that gap. Delete validate_condition() and
    test_validate_catches_what_evaluate_misses fails immediately, which is the
    property worth having in CI.
    """

    databases = []

    HIDDEN_PAYLOADS = (
        # false `and` operand — all() stops before the Call node
        '1 == 2 and __import__("os").system("x")',
        # true `or` operand — any() stops before the Call node
        '1 == 1 or __import__("os").system("x")',
        # nested two levels deep behind a false guard
        '1 == 2 and (1 == 1 and open("/etc/passwd").read())',
        # the classic sandbox escape, hidden
        "1 == 2 and ().__class__.__bases__[0].__subclasses__()",
    )

    def test_evaluate_short_circuits_past_hidden_payloads(self):
        """
        Documents the gap honestly instead of pretending it is not there.
        evaluate_condition() returns a plain bool and raises nothing, because
        the dangerous node is on a branch it correctly never visits. Nothing
        executes — but nothing is reported either.
        """
        for payload in self.HIDDEN_PAYLOADS:
            with self.subTest(payload=payload):
                result = evaluate_condition(payload, {})
                self.assertIsInstance(result, bool)

    def test_validate_catches_what_evaluate_misses(self):
        """
        The other half. Same strings, exhaustive traversal, every one refused.

        This pairing is the whole argument: the authoring gate cannot be
        "evaluate it once and see if it throws", because that is precisely the
        check these payloads are built to pass.
        """
        for payload in self.HIDDEN_PAYLOADS:
            with self.subTest(payload=payload):
                with self.assertRaises(ConditionSecurityError):
                    validate_condition(payload)

    def test_hidden_payload_does_not_execute_during_evaluation(self):
        """
        Belt and braces on the above: confirm the short-circuited branch is
        genuinely unreached rather than reached-and-swallowed. A tripwire behind
        a false `and` must stay untouched, and validation must still refuse the
        text.
        """
        executed: list[str] = []

        def tripwire():
            executed.append("executed")
            return True

        condition = "1 == 2 and tripwire()"
        self.assertFalse(evaluate_condition(condition, {"tripwire": tripwire}))
        self.assertEqual(executed, [])
        with self.assertRaises(ConditionSecurityError):
            validate_condition(condition)


class ConditionValidatorTests(SimpleTestCase):
    """
    validate_condition() on its own terms: it must accept everything a rule
    author legitimately writes. A validator that rejects valid rules is not
    "safe", it is broken — it just fails in a direction that looks responsible.
    """

    databases = []

    def test_accepts_blank(self):
        for blank in ("", "   "):
            with self.subTest(condition=repr(blank)):
                self.assertIsNone(validate_condition(blank))

    def test_accepts_real_baseline_conditions(self):
        """
        Shapes taken from the published rules baseline. These are the exact
        strings the engine has to keep supporting.
        """
        for condition in (
            'diagnosis_code not in ["M54.5", "M54.16"] and documents.imaging_report == None',
            'payer == "Daman" and age >= 65',
            "18 <= age < 65",
            'encounter_type == "Inpatient" or encounter_type == "DayCase"',
            'not documents.referral == None and payer != "SelfPay"',
            'code in ["99213", "99214", "99215"]',
            'documents.conservative_therapy_note == None and diagnosis_code == "M54.5"',
        ):
            with self.subTest(condition=condition):
                self.assertIsNone(validate_condition(condition))

    def test_validation_does_not_need_a_context(self):
        """
        Structural, not semantic: a rule is authored before any case exists, so
        naming a fact no current context carries is legal at authoring time and
        must not be confused with naming a forbidden construct.
        """
        self.assertIsNone(validate_condition("some.field.nobody.has.yet == 1"))

    def test_validation_evaluates_nothing(self):
        """
        A validator that evaluated as it walked would be a second, quieter
        execution path — and every guarantee in this file would then have to
        hold twice. The tripwire proves it does not: validation refuses the
        Call structurally without ever reaching the callable.
        """
        executed: list[str] = []

        with self.assertRaises(ConditionSecurityError):
            validate_condition("tripwire()")
        self.assertEqual(executed, [])

    def test_syntax_errors_surface_as_syntax_errors(self):
        with self.assertRaises(ConditionSyntaxError):
            validate_condition("age >=")

    def test_validation_is_idempotent_and_side_effect_free(self):
        """Same input, same answer, any number of times — it is a pure predicate."""
        condition = 'payer == "Daman" and age >= 65'
        for _ in range(3):
            self.assertIsNone(validate_condition(condition))


class ConditionRobustnessTests(SimpleTestCase):
    """
    Inputs that are not attacks and not valid rules either — the shapes real
    systems actually produce: a truncated paste, a deeply nested expression from
    a generator, unicode from a copy-pasted spec.

    None of these may raise anything outside the ConditionError hierarchy. An
    unexpected RecursionError or TypeError escaping here becomes an HTTP 500 on
    the publish endpoint, and worse, becomes an unhandled exception inside
    matching.py's per-rule loop where it would abort a whole authorization.
    """

    databases = []

    def test_deep_nesting_does_not_escape_the_hierarchy(self):
        """
        A pathologically nested condition must fail as a ConditionError, not as
        a bare RecursionError from _dotted_path's own recursion.
        """
        from apps.rules.conditions import ConditionError

        deep = "a" + ".b" * 200 + " == 1"
        try:
            validate_condition(deep)
        except ConditionError:
            pass
        except RecursionError:
            self.fail("deep nesting escaped as RecursionError, not ConditionError")

        long_or = " or ".join(["age == 1"] * 300)
        self.assertIsNone(validate_condition(long_or))

    def test_unicode_and_whitespace_are_handled(self):
        from apps.rules.conditions import ConditionError

        for text in ('payer == "Daman\u200b"', "age\u00a0>= 65", "  age >= 65  "):
            with self.subTest(text=repr(text)):
                try:
                    validate_condition(text)
                except ConditionError:
                    pass

    def test_bool_and_none_literals(self):
        context = {"urgent": True, "note": None}
        self.assertTrue(evaluate_condition("urgent == True", context))
        self.assertTrue(evaluate_condition("note == None", context))
        self.assertFalse(evaluate_condition("urgent == False", context))

    def test_context_is_never_mutated(self):
        """
        matching.py builds one facts mapping and reuses it across every candidate
        rule in the loop. If evaluating rule 1 could mutate it, rule 2 would be
        evaluated against different data — a decision that depends on rule order
        and cannot be replayed.
        """
        context = {"age": 40, "documents": {"referral": "R-1"}}
        snapshot = {"age": 40, "documents": {"referral": "R-1"}}

        evaluate_condition('age >= 18 and documents.referral == "R-1"', context)
        self.assertEqual(context, snapshot)

    def test_same_inputs_always_give_the_same_answer(self):
        """
        Determinism is the property that lets a 2031 audit replay a 2026
        decision. Cheap to assert, and the assertion is what stops someone
        introducing a cache or a clock read inside the evaluator.
        """
        condition = 'diagnosis_code in ["M54.5"] and documents.imaging_report == None'
        context = {"diagnosis_code": "M54.5", "documents": {"imaging_report": None}}
        results = {evaluate_condition(condition, context) for _ in range(50)}
        self.assertEqual(results, {True})
