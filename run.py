#!/usr/bin/env python3
"""
Production entry point.

Usage:
    python run.py

This starts FastAPI which serves:
- API at /api/*
- Static files from /out/ (Next.js build)
"""
import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "backend.main:app",
        # SECURITY: FastAPI chỉ phục vụ nội bộ (Next gọi qua loopback). Bind
        # 127.0.0.1 thay vì 0.0.0.0 để cổng 8000 không lộ ra Internet — toàn bộ
        # router ở đây dùng chung SCHEDULER_REFRESH_TOKEN, nhưng không có lý do
        # gì để mở cổng này cho bên ngoài.
        host="127.0.0.1",
        port=8000,
        reload=False,
        workers=1,
        log_level="info",
    )
