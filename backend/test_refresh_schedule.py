"""REFRESH-SCHEDULE — restart FastAPI không được đẩy lùi lịch refresh 4 giờ.

`interval` trigger mặc định đặt lần chạy đầu = start + interval. Mỗi lần
`fastapi-backend` restart vì deploy/crash, lịch lại bị đẩy lùi, gây cảnh báo
scheduler stalled dù hệ thống khoẻ. `next_refresh_run_time` giữ nhịp theo lượt
COMPLETED gần nhất và chỉ chạy bù sau 3 phút khi đã trễ hạn (P3 chạy bù sau
2 phút, nên refresh lùi 1 phút để không đụng khoá).

Chạy: python3 -m unittest backend.test_refresh_schedule
"""
import unittest
from datetime import datetime, timedelta

import pytz

from backend.scheduler import (
    REFRESH_CATCHUP_DELAY_MINUTES,
    next_refresh_run_time,
)

VN = pytz.timezone("Asia/Ho_Chi_Minh")


class NextRefreshRunTimeTest(unittest.TestCase):
    def setUp(self):
        self.now = VN.localize(datetime(2026, 12, 18, 20, 0))

    def test_keeps_schedule_when_due_is_in_future(self):
        last = self.now - timedelta(hours=2)  # còn 2h nữa mới tới nhịp 4h
        self.assertEqual(next_refresh_run_time(self.now, 4, last), last + timedelta(hours=4))

    def test_catches_up_soon_when_overdue(self):
        last = self.now - timedelta(hours=5)
        self.assertEqual(
            next_refresh_run_time(self.now, 4, last),
            self.now + timedelta(minutes=REFRESH_CATCHUP_DELAY_MINUTES),
        )

    def test_no_previous_success_runs_soon(self):
        self.assertEqual(
            next_refresh_run_time(self.now, 4, None),
            self.now + timedelta(minutes=REFRESH_CATCHUP_DELAY_MINUTES),
        )

    def test_daily_cron_mode_returns_none(self):
        self.assertIsNone(next_refresh_run_time(self.now, 0, None))

    def test_naive_utc_timestamp_is_interpreted_as_utc(self):
        # completed_at từ Postgres có thể trả về naive UTC.
        last_utc_naive = datetime(2026, 12, 18, 18, 0)  # 18:00 UTC = 01:00 VN 19/12
        due = next_refresh_run_time(self.now, 4, last_utc_naive)
        # 18:00 UTC 18/12 = 01:00 VN 19/12; +4h = 05:00 VN 19/12.
        self.assertEqual(due.astimezone(VN), VN.localize(datetime(2026, 12, 19, 5, 0)))


if __name__ == "__main__":
    unittest.main()
