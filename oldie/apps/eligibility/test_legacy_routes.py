import uuid

from django.test import SimpleTestCase
from django.urls import Resolver404, resolve


class RemovedLegacyEligibilityRouteTests(SimpleTestCase):
    def test_claim_and_case_scoped_eligibility_routes_are_absent(self):
        parent_id = uuid.uuid4()
        check_id = uuid.uuid4()

        for parent in ("claim", "case"):
            for suffix in ("eligibility/", "eligibility/run/", f"eligibility/{check_id}/"):
                with self.subTest(parent=parent, suffix=suffix):
                    with self.assertRaises(Resolver404):
                        resolve(f"/api/{parent}/{parent_id}/{suffix}")

    def test_visit_scoped_eligibility_routes_remain_mounted(self):
        visit_id = uuid.uuid4()

        for prefix in ("", "/api"):
            for suffix, url_name in (
                ("", "visit-eligibility"),
                ("/history", "visit-eligibility-history"),
                ("/benefits", "visit-eligibility-benefits"),
                ("/resolve", "visit-eligibility-resolve"),
                ("/bypass", "visit-eligibility-bypass"),
                ("/reconcile", "visit-eligibility-reconcile"),
            ):
                with self.subTest(prefix=prefix, suffix=suffix):
                    match = resolve(f"{prefix}/v1/visits/{visit_id}/eligibility{suffix}")
                    self.assertEqual(match.url_name, url_name)
                    self.assertEqual(match.kwargs["visit_id"], visit_id)
