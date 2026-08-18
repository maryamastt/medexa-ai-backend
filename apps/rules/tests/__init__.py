"""
Group K test suite — apps/rules.

Split into two kinds of test case, and the split is load-bearing rather than
cosmetic:

  SimpleTestCase (databases = [])   test_conditions, test_specificity,
                                    test_matching_logic, test_conflicts,
                                    test_outcomes
  TransactionTestCase / TestCase    test_evaluation_db, test_learned, test_api

conditions.py, the ranking and conflict logic in matching.py, the interval
algebra in conflicts.py and combine_outcomes() in evaluation.py are a
functional core: pure functions over plain data, with no database underneath.
SimpleTestCase does not merely skip database setup for those — it makes any
database access raise. So these tests assert something stronger than "the
answer is right". They assert the functional core is still pure, and they fail
loudly the day someone adds a convenience ORM lookup inside specificity() or
_conflict(), instead of that change quietly costing a query per rule per case
forever.

Run with the test settings module, which refuses to touch a non-local database:

    python manage.py test apps.rules --settings=config.settings_test
"""
