"""MISFIRE-GRACE — job `interval` phải có `misfire_grace_time` rõ ràng.

APScheduler mặc định `misfire_grace_time=1` giây: event loop bận quá 1 giây
(ví dụ watcher trễ 10 giây, fast lane trễ 1,4 giây trên VPS) là tick bị bỏ
âm thầm (`Run time of job ... was missed by ...`). Helper
`interval_misfire_grace_time` trả grace bằng tròn cả nhịp (tối thiểu 1 giây);
`coalesce=True` gộp các lượt lỡ thành một lượt chạy bù.

Chạy: python3 -m unittest backend.test_scheduler_misfire
"""
import unittest

from backend.scheduler import (
    CRON_MISFIRE_GRACE_SECONDS,
    DataRefreshScheduler,
    interval_misfire_grace_time,
)


class IntervalMisfireGraceTimeTest(unittest.TestCase):
    def test_rounds_interval_to_whole_seconds(self):
        self.assertEqual(interval_misfire_grace_time(minutes=30), 1800)
        self.assertEqual(interval_misfire_grace_time(minutes=3), 180)
        self.assertEqual(interval_misfire_grace_time(minutes=10), 600)
        self.assertEqual(interval_misfire_grace_time(hours=4), 14400)
        self.assertEqual(interval_misfire_grace_time(seconds=30), 30)
        self.assertEqual(
            interval_misfire_grace_time(hours=1, minutes=2, seconds=3), 3723
        )

    def test_never_below_one_second(self):
        self.assertEqual(interval_misfire_grace_time(), 1)
        self.assertEqual(interval_misfire_grace_time(minutes=0), 1)
        self.assertEqual(interval_misfire_grace_time(minutes=-5), 1)
        self.assertEqual(interval_misfire_grace_time(seconds=0.4), 1)
        self.assertEqual(interval_misfire_grace_time(seconds=0.6), 1)

    def test_cron_jobs_use_explicit_five_minute_grace(self):
        # Job cron hằng ngày (refresh/movers/snapshot/P3) cũng không để mặc định 1s.
        self.assertEqual(CRON_MISFIRE_GRACE_SECONDS, 300)
        self.assertGreaterEqual(CRON_MISFIRE_GRACE_SECONDS, 60)


class _FakeScheduler:
    def __init__(self):
        self.jobs = {}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def remove_job(self, job_id):
        self.jobs.pop(job_id, None)

    def add_job(self, func, **kwargs):
        self.jobs[kwargs["id"]] = kwargs


class IntervalJobWiringTest(unittest.TestCase):
    def setUp(self):
        self.scheduler = DataRefreshScheduler()
        self.fake = _FakeScheduler()
        self.scheduler.scheduler = self.fake

    def test_radar_jobs_set_grace_equal_to_interval(self):
        self.scheduler._apply_radar_cohort_job(30)
        self.assertEqual(
            self.fake.jobs["radar_cohort"]["misfire_grace_time"], 1800
        )
        self.scheduler._apply_radar_bias_outcome_job(10)
        self.assertEqual(
            self.fake.jobs["radar_bias_outcomes"]["misfire_grace_time"], 600
        )
        self.scheduler._apply_radar_fast_job(3)
        self.assertEqual(self.fake.jobs["radar_fast"]["misfire_grace_time"], 180)
        self.scheduler._apply_radar_outbox_job()
        self.assertEqual(
            self.fake.jobs["radar_alert_outbox"]["misfire_grace_time"], 60
        )

    def test_catalyst_jobs_set_grace_equal_to_interval(self):
        self.scheduler._apply_catalyst_jobs(
            True,
            {
                "announcements": 5,
                "news": 15,
                "unlocks": 60,
                "cohort": 0,
                "biasOutcomes": 0,
            },
        )
        self.assertEqual(
            self.fake.jobs["catalyst_announcements"]["misfire_grace_time"], 300
        )
        self.assertEqual(
            self.fake.jobs["catalyst_news"]["misfire_grace_time"], 900
        )
        self.assertEqual(
            self.fake.jobs["catalyst_unlocks"]["misfire_grace_time"], 3600
        )
        self.assertNotIn("radar_cohort", self.fake.jobs)


if __name__ == "__main__":
    unittest.main()
