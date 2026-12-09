"""
FastAPI Main Application
- Dev: API only at :8000 (Next.js runs separately on :3000)
- Prod: Next.js server is primary, FastAPI serves as backup API
- Static export NOT recommended due to Next.js API routes dependency
"""
import logging
from pathlib import Path
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

from backend.config import resolve_log_level, settings
from backend.database import init_db
from backend.api.deps import require_scheduler_token
from backend.api import (
    dashboard_router,
    narratives_router,
    coins_router,
    watchlist_router,
    refresh_router,
    admin_router,
    system_router,
    chat_compute_router,
)

# Static files support is OPTIONAL - Next.js is the primary server
# This only activates if you manually build Next.js static export
OUT_DIR = Path(__file__).parent.parent / "out"
IS_PRODUCTION = OUT_DIR.exists() and (OUT_DIR / "index.html").exists()

# LOG_LEVEL (env) → mức log của process FastAPI; trước đây biến này được khai
# báo nhưng không ai đọc. uvicorn vẫn tự cấu hình logger riêng của nó.
logging.basicConfig(level=resolve_log_level(settings.log_level))


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan events"""
    # Startup
    print("Starting Narrative Health Dashboard...")
    await init_db()
    print("Database initialized")

    # ENV-GUARD-01 (khớp src/lib/env/runtime-guard.ts): scheduler chỉ chạy ở
    # production thật. `.env` máy dev có thể là APP_ENV=production trỏ DB thật;
    # thiếu PRODUCTION_ALLOWED_HOSTS cũng nghĩa là chưa cấu hình production nên
    # không được tự động gọi /api/refresh, movers hay job radar vào DB đó.
    app_env = (settings.app_env or "").strip().lower()
    # Đọc qua Settings (`.env`), không `os.getenv` — xem `backend/config.py`.
    allowed_hosts = (settings.production_allowed_hosts or "").strip()
    if app_env != "production":
        print(
            "[ENV-GUARD] Scheduler disabled — APP_ENV must be 'production' "
            f"(got '{settings.app_env or 'unset'}'); refusing to run scheduled jobs."
        )
    elif not allowed_hosts:
        print(
            "[ENV-GUARD] Scheduler disabled — PRODUCTION_ALLOWED_HOSTS is empty; "
            "refusing to run scheduled jobs from an unconfigured runtime."
        )
    else:
        from backend.scheduler import start_scheduler
        await start_scheduler()

    yield

    # Shutdown
    from backend.scheduler import stop_scheduler
    stop_scheduler()
    print("Shutting down...")


# SECURITY: OpenAPI/docs là bản đồ API — chỉ mở ngoài production.
IS_PRODUCTION_ENV = (settings.app_env or "").strip().lower() == "production"

app = FastAPI(
    title="Crypto Narrative Health Dashboard",
    description="Decision Support Dashboard for Crypto Narratives",
    version="1.3.0",
    lifespan=lifespan,
    docs_url=None if IS_PRODUCTION_ENV else "/api/docs",
    redoc_url=None if IS_PRODUCTION_ENV else "/api/redoc",
    openapi_url=None if IS_PRODUCTION_ENV else "/api/openapi.json",
)

# CORS - needed for development mode
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",  # Next.js dev server
        "http://127.0.0.1:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# API Routes - prefix /api
#
# SCHEDULER-AUTH: mọi router đọc/ghi dữ liệu (kể cả CRUD công khai trước đây)
# yêu cầu `X-Scheduler-Token` khớp SCHEDULER_REFRESH_TOKEN. Chỉ health/dashboard
# nội bộ là công khai; frontend không gọi FastAPI trực tiếp (Next dùng DB).
_guarded = [Depends(require_scheduler_token)]

app.include_router(system_router, prefix="/api")
app.include_router(dashboard_router, prefix="/api", dependencies=_guarded)
app.include_router(narratives_router, prefix="/api", dependencies=_guarded)
app.include_router(coins_router, prefix="/api", dependencies=_guarded)
app.include_router(watchlist_router, prefix="/api", dependencies=_guarded)
app.include_router(refresh_router, prefix="/api", dependencies=_guarded)
app.include_router(admin_router, prefix="/api/admin", dependencies=_guarded)
app.include_router(chat_compute_router, prefix="/api/compute", dependencies=_guarded)

# Production: Serve Next.js static files
if IS_PRODUCTION:
    print(f"Production mode: Serving static files from {OUT_DIR}")

    # Serve Next.js static assets
    if (OUT_DIR / "_next").exists():
        app.mount(
            "/_next",
            StaticFiles(directory=str(OUT_DIR / "_next")),
            name="next-assets",
        )

    # Serve public assets
    if (OUT_DIR / "public").exists():
        app.mount(
            "/public",
            StaticFiles(directory=str(OUT_DIR / "public")),
            name="public-assets",
        )

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        """Serve Next.js static files with fallback to index.html"""
        # Skip API routes
        if full_path.startswith("api/"):
            return {"error": "Not found"}, 404
        
        # Try to serve the exact file
        file_path = OUT_DIR / full_path
        if file_path.is_file():
            return FileResponse(str(file_path))
        
        # Try with .html extension
        html_path = OUT_DIR / f"{full_path}.html"
        if html_path.is_file():
            return FileResponse(str(html_path))
        
        # Try index.html in directory
        index_path = OUT_DIR / full_path / "index.html"
        if index_path.is_file():
            return FileResponse(str(index_path))
        
        # Fallback to root index.html (SPA routing)
        root_index = OUT_DIR / "index.html"
        if root_index.exists():
            return FileResponse(str(root_index))
        
        return {"error": "Not found"}, 404

else:
    print("Development mode: API only at :8000")
    print("Run Next.js separately with: npm run dev")
