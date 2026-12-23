"""REFRESH-CLEANUP — scheduler phải gọi POST /api/refresh/cleanup định kỳ.

Endpoint cleanup trước đây không có job nào gọi. Job mới dùng chung
SCHEDULER_REFRESH_TOKEN và gửi header X-Scheduler-Token.

Chạy: python3 -m unittest backend.test_refresh_cleanup
"""
import asyncio
import unittest
from unittest import mock

from backend.scheduler import DataRefreshScheduler, REFRESH_CLEANUP_ENDPOINT


class _FakeResponse:
    status_code = 200
    text = ""

    def json(self):
        return {"success": True, "data": {"cleanedCount": 2, "pruned": {"rate_limits": 5}}}


class _FakeClient:
    calls = []

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, json=None, headers=None, timeout=None):
        _FakeClient.calls.append(
            {"url": url, "json": json, "headers": headers or {}, "timeout": timeout}
        )
        return _FakeResponse()


class RefreshCleanupJobTest(unittest.TestCase):
    def setUp(self):
        _FakeClient.calls = []

    def test_posts_cleanup_endpoint_with_refresh_token(self):
        with mock.patch("backend.scheduler.httpx.AsyncClient", _FakeClient), \
                mock.patch("backend.scheduler.settings.scheduler_refresh_token", "refresh-secret"), \
                mock.patch("backend.scheduler.settings.scheduler_cleanup_timeout", 60):
            asyncio.run(DataRefreshScheduler()._run_refresh_cleanup())

        self.assertEqual(len(_FakeClient.calls), 1)
        call = _FakeClient.calls[0]
        self.assertEqual(call["url"], REFRESH_CLEANUP_ENDPOINT)
        self.assertTrue(call["url"].endswith("/api/refresh/cleanup"))
        self.assertEqual(call["headers"].get("X-Scheduler-Token"), "refresh-secret")
        self.assertEqual(call["timeout"], 60)

    def test_missing_token_still_calls_endpoint_so_next_returns_401(self):
        with mock.patch("backend.scheduler.httpx.AsyncClient", _FakeClient), \
                mock.patch("backend.scheduler.settings.scheduler_refresh_token", ""), \
                mock.patch("backend.scheduler.settings.scheduler_cleanup_timeout", 60):
            asyncio.run(DataRefreshScheduler()._run_refresh_cleanup())

        self.assertEqual(len(_FakeClient.calls), 1)
        self.assertNotIn("X-Scheduler-Token", _FakeClient.calls[0]["headers"])


if __name__ == "__main__":
    unittest.main()
