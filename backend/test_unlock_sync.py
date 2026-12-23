"""ALERT-06-SCHED — scheduler phải đồng bộ unlock (collector → event_risks) mỗi ngày.

Trước đây POST /api/admin/events/sync-unlocks chỉ chạy khi admin bấm tay. Job
mới gọi POST /api/events/sync-unlocks và dùng chung SCHEDULER_CATALYST_TOKEN.

Chạy: python3 -m unittest backend.test_unlock_sync
"""
import asyncio
import unittest
from unittest import mock

from backend.scheduler import DataRefreshScheduler, UNLOCK_SYNC_ENDPOINT


class _FakeResponse:
    status_code = 200
    text = ""

    def json(self):
        return {
            "success": True,
            "data": {
                "configured": True,
                "fetched": 10,
                "matched": 4,
                "upserted": 4,
                "errors": [],
            },
        }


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


class UnlockSyncJobTest(unittest.TestCase):
    def setUp(self):
        _FakeClient.calls = []

    def test_posts_unlock_sync_endpoint_with_catalyst_token(self):
        with mock.patch("backend.scheduler.httpx.AsyncClient", _FakeClient), \
                mock.patch("backend.scheduler.settings.scheduler_catalyst_token", "catalyst-secret"), \
                mock.patch("backend.scheduler.settings.scheduler_unlock_sync_timeout", 90):
            asyncio.run(DataRefreshScheduler()._run_unlock_sync())

        self.assertEqual(len(_FakeClient.calls), 1)
        call = _FakeClient.calls[0]
        self.assertEqual(call["url"], UNLOCK_SYNC_ENDPOINT)
        self.assertTrue(call["url"].endswith("/api/events/sync-unlocks"))
        self.assertEqual(call["headers"].get("X-Scheduler-Token"), "catalyst-secret")
        self.assertEqual(call["json"], {})
        self.assertEqual(call["timeout"], 90)

    def test_missing_token_still_calls_endpoint_so_next_returns_401(self):
        with mock.patch("backend.scheduler.httpx.AsyncClient", _FakeClient), \
                mock.patch("backend.scheduler.settings.scheduler_catalyst_token", ""), \
                mock.patch("backend.scheduler.settings.scheduler_unlock_sync_timeout", 90):
            asyncio.run(DataRefreshScheduler()._run_unlock_sync())

        self.assertEqual(len(_FakeClient.calls), 1)
        self.assertNotIn("X-Scheduler-Token", _FakeClient.calls[0]["headers"])


if __name__ == "__main__":
    unittest.main()
