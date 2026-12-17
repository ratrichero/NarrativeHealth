import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // BUILD-SWAP: deploy.sh build vào thư mục tạm để process cũ vẫn phục vụ
  // .next hiện tại; build xong mới đổi thư mục rồi restart.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // SEC-HEADERS: không lộ framework và chặn các vector clickjacking/MIME sniff.
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
        ],
      },
    ];
  },

  // IMPORTANT: Do NOT enable "output: 'export'" as it will disable API routes
  // Current architecture uses Next.js API routes for data refresh operations
  // FastAPI is configured as backup but Next.js is the primary API server
  
  // If you want to switch to static export (no API routes), you would need to:
  // 1. Enable output: "export" and images: { unoptimized: true }
  // 2. Move all API logic to FastAPI backend
  // 3. Update scheduler to call FastAPI endpoints only
  // 4. Remove Next.js API routes
  
  // Current recommendation: Keep Next.js in server mode with API routes enabled
  // This provides the best balance of performance and feature set
  
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || "",
  },
  // Cloud preview: dev server chạy sau proxy của Freebuff nên phải cho phép
  // đúng host preview (truyền qua env, không hardcode hostname vào repo).
  allowedDevOrigins: (process.env.NEXT_ALLOWED_DEV_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  experimental: {
    // BUILD-STABILITY: "Collecting page data" spawns one worker per route
    // (63 on this app). Each worker imports its route module including the
    // DB pool — on a small VPS this OOM-kills the build (SIGKILL, or it just
    // looks "frozen" at "Running TypeScript / Collecting page data"). Cap
    // the workers so the build finishes on low-RAM servers.
    cpus: 2,
    workerThreads: false,
  },
};

export default nextConfig;
