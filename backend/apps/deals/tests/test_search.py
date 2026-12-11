import uuid

from apps.clients.models import Client
from apps.common.tests.auth_utils import AuthenticatedAPITestCase
from apps.deals.models import Deal
from django.contrib.auth.models import User
from rest_framework import status


class DealSearchByIdTests(AuthenticatedAPITestCase):
    def setUp(self):
        super().setUp()
        self.seller = User.objects.create_user(
            username="seller-search", password="pass"  # pragma: allowlist secret
        )
        self.client_obj = Client.objects.create(
            name="Иван Иванов",
            phone="+7 (900) 000-00-01",
        )
        self.target_deal = Deal.objects.create(
            id=uuid.UUID("11111111-1111-1111-1111-111111111111"),
            title="Ипотека",
            description="Заявка по ипотеке",
            client=self.client_obj,
            seller=self.seller,
            status="open",
            stage_name="initial",
        )
        self.other_deal = Deal.objects.create(
            id=uuid.UUID("22222222-2222-2222-2222-222222222222"),
            title="КАСКО",
            description="Автострахование",
            client=self.client_obj,
            seller=self.seller,
            status="open",
            stage_name="initial",
        )
        self.formatted_phone_client = Client.objects.create(
            name="Петр Петров",
            phone="+7 (901) 234-45-01",
        )
        self.formatted_phone_deal = Deal.objects.create(
            id=uuid.UUID("33333333-3333-3333-3333-333333333333"),
            title="ОСАГО",
            description="Полис для теста телефона",
            client=self.formatted_phone_client,
            seller=self.seller,
            status="open",
            stage_name="initial",
        )
        self.authenticate(self.seller)

    @staticmethod
    def _extract_ids(response):
        payload = response.data if isinstance(response.data, dict) else {}
        results = payload.get("results", payload if isinstance(payload, list) else [])
        return [str(item["id"]) for item in results]

    def test_search_finds_deal_by_full_uuid(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": str(self.target_deal.id)},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        deal_ids = self._extract_ids(response)
        self.assertIn(str(self.target_deal.id), deal_ids)
        self.assertNotIn(str(self.other_deal.id), deal_ids)

    def test_search_finds_deal_by_short_uuid_prefix(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": str(self.target_deal.id)[:8]},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        deal_ids = self._extract_ids(response)
        self.assertIn(str(self.target_deal.id), deal_ids)
        self.assertNotIn(str(self.other_deal.id), deal_ids)

    def test_search_does_not_return_matches_for_irrelevant_query(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": "not-existing-query"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(self._extract_ids(response), [])

    def test_search_keeps_existing_title_and_client_search(self):
        response_by_title = self.api_client.get(
            "/api/v1/deals/",
            {"search": "Ипотека"},
            format="json",
        )
        response_by_client = self.api_client.get(
            "/api/v1/deals/",
            {"search": "Иванов"},
            format="json",
        )

        self.assertEqual(response_by_title.status_code, status.HTTP_200_OK)
        self.assertEqual(response_by_client.status_code, status.HTTP_200_OK)
        self.assertIn(str(self.target_deal.id), self._extract_ids(response_by_title))
        self.assertIn(str(self.target_deal.id), self._extract_ids(response_by_client))

    def test_search_is_case_insensitive_for_title(self):
        response_lower = self.api_client.get(
            "/api/v1/deals/",
            {"search": "ипотека"},
            format="json",
        )
        response_upper = self.api_client.get(
            "/api/v1/deals/",
            {"search": "ИПОТЕКА"},
            format="json",
        )

        self.assertEqual(response_lower.status_code, status.HTTP_200_OK)
        self.assertEqual(response_upper.status_code, status.HTTP_200_OK)
        lower_ids = self._extract_ids(response_lower)
        upper_ids = self._extract_ids(response_upper)
        self.assertIn(str(self.target_deal.id), lower_ids)
        self.assertIn(str(self.target_deal.id), upper_ids)
        self.assertNotIn(str(self.other_deal.id), lower_ids)
        self.assertNotIn(str(self.other_deal.id), upper_ids)

    def test_search_finds_deal_by_last_phone_digits(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": "0001"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        deal_ids = self._extract_ids(response)
        self.assertIn(str(self.target_deal.id), deal_ids)
        self.assertNotIn(str(self.formatted_phone_deal.id), deal_ids)

    def test_search_finds_deal_by_phone_digits_across_formatting(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": "4501"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        deal_ids = self._extract_ids(response)
        self.assertIn(str(self.formatted_phone_deal.id), deal_ids)
        self.assertNotIn(str(self.target_deal.id), deal_ids)

    def test_search_finds_deals_by_full_phone_with_spaces(self):
        for phone in ("79000000001", "+7 (900) 000-00-01", "7 900 000 00 01"):
            with self.subTest(phone=phone):
                response = self.api_client.get(
                    "/api/v1/deals/", {"search": phone}, format="json"
                )

                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertCountEqual(
                    self._extract_ids(response),
                    [str(self.target_deal.id), str(self.other_deal.id)],
                )

    def test_search_ignores_short_phone_digit_fragments(self):
        response = self.api_client.get(
            "/api/v1/deals/",
            {"search": "45"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(self._extract_ids(response), [])
