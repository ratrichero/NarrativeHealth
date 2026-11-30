"""RADAR-TG — job scheduler `radar_outbox`.

Drain outbox alert radar là job riêng (retry đúng backoff 30s/2m/10m). Test này
khoá phần scheduler phải giữ, không phụ thuộc Next.js:

1. gửi `X-Scheduler-Token` bằng token chung `scheduler_catalyst_token`;
2. timeout tối thiểu 30s dù cấu hình nhỏ hơn;
3. non-200 chỉ log lỗi, không ném ra ngoài;
4. `ConnectError`/`TimeoutException` không làm sập scheduler.

Chạy: python3 -m unittest backend.test_radar_outbox
"""
import json
import unittest
from unittest import mock

from httpx import ConnectError, TimeoutException

from backend.scheduler import DataRefreshScheduler


class _FakeResponse:
    def __init__(self, status_code: int, payload):
        self.status_code = status_code
        self._payload = payload
        self.text = json.dumps(payload)

    def json(self):
        return self._payload


class _FakeClient:
    """Trả một response đã chuẩn bị, hoặc ném Exception nếu item là Exception."""

    def __init__(self, item):
        self._item = item
        self.calls = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def post(self, url, json=None, headers=None, timeout=None):
        self.calls.append(
            {"url": url, "json": json, "headers": headers or {}, "timeout": timeout}
        )
        if isinstance(self._item, Exception):
            raise self._item
        return self._item


def success_payload() -> dict:
    return {
        "success": True,
        "data": {
            "due": 3,
            "sent": 2,
            "retried": 1,
            "failed": 0,
            "suppressed": 1,
        },
    }


class RadarOutboxJobTest(unittest.IsolatedAsyncioTestCase):
    async def _invoke(self, async_client_cls, item, token="secret-token", timeout=5):
        client = _FakeClient(item)
        async_client_cls.return_value = client
        with mock.patch(
            "backend.scheduler.settings.scheduler_catalyst_token", token
        ), mock.patch(
            "backend.scheduler.settings.scheduler_radar_outbox_timeout", timeout
        ):
            await DataRefreshScheduler()._run_radar_outbox()
        return client

    @mock.patch("backend.scheduler.httpx.AsyncClient")
    async def test_posts_outbox_with_token_header_and_logs_counts(
        self, async_client_cls
    ):
        with self.assertLogs("backend.scheduler", level="INFO") as logs:
            client = await self._invoke(async_client_cls, _FakeResponse(200, success_payload()))

        call = client.calls[0]
        self.assertTrue(call["url"].endswith("/api/market/radar/outbox"))
        self.assertEqual(call["headers"], {"X-Scheduler-Token": "secret-token"})
        self.assertEqual(call["json"], {})
        joined = "\n".join(logs.output)
        self.assertIn("due=3", joined)
        self.assertIn("sent=2", joined)
        self.assertIn("retried=1", joined)
        self.assertIn("failed=0", joined)
        self.assertIn("suppressed=1", joined)

    @mock.patch("backend.scheduler.httpx.AsyncClient")
    async def test_timeout_floor_is_30_seconds(self, async_client_cls):
        client = await self._invoke(
            async_client_cls, _FakeResponse(200, success_payload()), timeout=5
        )
        self.assertEqual(client.calls[0]["timeout"], 30)

        client = await self._invoke(
            async_client_cls, _FakeResponse(200, success_payload()), timeout=90
        )
        self.assertEqual(client.calls[0]["timeout"], 90)

    @mock.patch("backend.scheduler.httpx.AsyncClient")
    async def test_non_200_is_logged_without_raising(self, async_client_cls):
        with self.assertLogs("backend.scheduler", level="ERROR") as logs:
            await self._invoke(
                async_client_cls, _FakeResponse(401, {"success": False})
            )
        self.assertIn("status 401", "\n".join(logs.output))

    @mock.patch("backend.scheduler.httpx.AsyncClient")
    async def test_connect_error_does_not_crash_job(self, async_client_cls):
        with self.assertLogs("backend.scheduler", level="ERROR") as logs:
            await self._invoke(async_client_cls, ConnectError("refused"))
        self.assertIn("connection failed", "\n".join(logs.output))

    @mock.patch("backend.scheduler.httpx.AsyncClient")
    async def test_timeout_exception_does_not_crash_job(self, async_client_cls):
        with self.assertLogs("backend.scheduler", level="ERROR") as logs:
            await self._invoke(async_client_cls, TimeoutException("slow"))
        self.assertIn("timeout", "\n".join(logs.output))


if __name__ == "__main__":
    unittest.main()
