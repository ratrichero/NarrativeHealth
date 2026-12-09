"""
Scheduler-token auth cho FastAPI.

Vì sao: `run.py` từng bind 0.0.0.0:8000 và mọi router (kể cả admin/refresh/CRUD)
không có xác thực — nếu cổng 8000 lộ ra ngoài thì toàn bộ DB bị ghi tự do.
Đồng bộ với `src/lib/env/scheduler-token.ts` bên Next: cùng header
`X-Scheduler-Token`, cùng biến `SCHEDULER_REFRESH_TOKEN`, so sánh timing-safe,
fail-closed khi chưa cấu hình.
"""
import hmac

from fastapi import Header, HTTPException

from backend.config import settings

HEADER_NAME = "x-scheduler-token"
TOKEN_ENV = "SCHEDULER_REFRESH_TOKEN"


async def require_scheduler_token(
    x_scheduler_token: str | None = Header(default=None),
) -> None:
    # Đọc qua Settings: token nằm trong `.env`, mà pydantic chỉ nạp vào model
    # (không ghi `os.environ`) — `os.getenv` cũ luôn rỗng → mọi route trả 503.
    expected = (settings.scheduler_refresh_token or "").strip()

    if not expected:
        # Fail-closed: chưa cấu hình token thì không mở endpoint ghi.
        raise HTTPException(
            status_code=503,
            detail=f"{TOKEN_ENV} is not configured on the server.",
        )

    if not x_scheduler_token or not hmac.compare_digest(x_scheduler_token, expected):
        raise HTTPException(
            status_code=401,
            detail="Unauthorized — missing or invalid X-Scheduler-Token.",
        )
