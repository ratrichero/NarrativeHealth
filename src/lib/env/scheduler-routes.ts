/**
 * Các route server-to-server dùng `X-Scheduler-Token` (authorizeSchedulerRequest).
 *
 * Dùng chung cho middleware (miễn trừ lớp user-auth toàn cục) và test để hai
 * nơi không lệch nhau. Miễn trừ ở middleware KHÔNG mở quyền truy cập: mỗi
 * route Node vẫn tự kiểm token và trả 401 khi thiếu/sai.
 *
 * `:param` khớp đúng một segment đường dẫn.
 */
export const SCHEDULER_TOKEN_ROUTES = [
  "/api/refresh",
  "/api/refresh/cleanup",
  "/api/refresh/coin/:id",
  "/api/refresh/narrative/:id",
  "/api/catalyst/sync",
  "/api/events/sync-unlocks",
  "/api/track-record/snapshots",
  "/api/square/movers",
  "/api/market/radar/cohort",
  "/api/market/radar/bias-outcomes",
  "/api/market/radar/outbox",
  "/api/scheduler/p3/execute",
] as const;

const SCHEDULER_TOKEN_ROUTE_MATCHERS = SCHEDULER_TOKEN_ROUTES.map((route) => {
  const pattern = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:[^/]+/g, "[^/]+");
  return new RegExp(`^${pattern}$`);
});

export function isSchedulerTokenRoute(pathname: string): boolean {
  return SCHEDULER_TOKEN_ROUTE_MATCHERS.some((matcher) => matcher.test(pathname));
}
