// CHAT-P1: SSE chat endpoint — POST /api/chat
// Body: { sessionId, message, fingerprint? }
// Streams events: status → delta* → done { provider, toolCalls } | error

import { NextRequest, NextResponse } from "next/server";
import {
  ensureSession,
  runChatTurnStream,
  sessionBelongsTo,
} from "@/lib/chat/orchestrator";
import { clientIpFromHeaders } from "@/lib/market/rate-limit";
import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { CHAT_ID_COOKIE, resolveChatClientId } from "@/lib/chat/client-id";

export const dynamic = "force-dynamic";

// CHAT-RATE-DB: 20 messages / minute per client, stored in Postgres
// (`rate_limits`) so a restart or a second instance does not reset it.
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
// CHAT-NEWID: request không có cookie hợp lệ sẽ bị cấp id mới, nên kẻ xấu có
// thể xoá cookie mỗi lần gửi để có bucket rate/quota mới. Chặn thêm bằng hai
// bucket dùng chung chỉ áp cho request chưa có cookie: người dùng thật nhận
// cookie ngay ở response đầu và không chạm bucket này lần sau.
const NEW_CLIENT_RATE_LIMIT = 10;
const NEW_CLIENT_DAILY_LIMIT = 300;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function POST(req: NextRequest) {
  // CHAT-ID: signed cookie identifies anonymous clients when there is no
  // trusted IP (TRUST_PROXY unset). Attach it to every response when new.
  const clientId = resolveChatClientId(
    req.cookies.get(CHAT_ID_COOKIE)?.value,
    req.nextUrl.protocol === "https:"
  );
  const withCookie = (res: Response): Response => {
    if (clientId.setCookie) res.headers.append("set-cookie", clientId.setCookie);
    return res;
  };

  let body: { sessionId?: string; message?: string; fingerprint?: string };
  try {
    body = await req.json();
  } catch {
    return withCookie(NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 }));
  }

  const sessionId = body.sessionId?.slice(0, 64);
  const message = body.message?.trim().slice(0, 2000);
  const fingerprint = (body.fingerprint ?? "anon").slice(0, 128);

  if (!sessionId || !message) {
    return withCookie(NextResponse.json({ success: false, error: "sessionId and message are required" }, { status: 400 }));
  }

  // CHAT-RATE: Postgres counter keyed by trusted IP when available, otherwise
  // the signed cookie id — client-controlled fingerprint/sessionId no longer
  // reset the limit.
  const clientIp = clientIpFromHeaders(req.headers);
  const clientKey = clientIp !== "unknown" ? `ip:${clientIp}` : `cookie:${clientId.id}`;

  if (clientId.setCookie) {
    const [freshRate, freshQuota] = await Promise.all([
      consumeRateLimit("chat:newclient:rate", NEW_CLIENT_RATE_LIMIT, RATE_WINDOW_MS),
      consumeRateLimit("chat:newclient:daily", NEW_CLIENT_DAILY_LIMIT, DAY_WINDOW_MS),
    ]);
    if (!freshRate.allowed || !freshQuota.allowed) {
      const retryAfterSec = Math.max(1, freshRate.retryAfterSec, freshQuota.retryAfterSec);
      const res = NextResponse.json(
        { success: false, error: "Hệ thống đang nhận quá nhiều phiên chat mới. Vui lòng thử lại sau." },
        { status: 429, headers: { "retry-after": String(retryAfterSec) } }
      );
      return withCookie(res);
    }
  }

  const rate = await consumeRateLimit(`chat:rate:${clientKey}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!rate.allowed) {
    const res = NextResponse.json(
      { success: false, error: "Bạn đang gửi tin nhắn quá nhanh. Vui lòng chờ một lát." },
      { status: 429, headers: { "retry-after": String(rate.retryAfterSec) } }
    );
    return withCookie(res);
  }

  // CHAT-QUOTA: cùng khoá clientKey, lưu trong Postgres (`chat_quota_usage`)
  // nên đổi sessionId/restart không reset hạn mức ngày.
  const quotaKey = clientKey;

  // CHAT-IDOR-POST: GET đối chiếu fingerprint chủ phiên, POST thì không — nếu
  // bỏ qua bước này, ai biết sessionId là ghi được vào hội thoại người khác và
  // nhận câu trả lời dựng từ lịch sử của họ. Kiểm tra TRƯỚC ensureSession để
  // không tạo/ghi đè phiên lạ.
  if (!(await sessionBelongsTo(sessionId, fingerprint))) {
    return withCookie(NextResponse.json(
      { success: false, error: "Không có quyền dùng phiên chat này." },
      { status: 403 }
    ));
  }

  await ensureSession(sessionId, fingerprint);

  // CHAT-ABORT: client đóng tab/ngắt SSE phải dừng cả lượt đang chạy, nếu không
  // provider vẫn sinh tiếp (tốn quota) và orchestrator còn ghi câu trả lời vào
  // DB cho một phiên không còn ai đọc.
  const abort = new AbortController();
  const onClientAbort = () => abort.abort();
  req.signal.addEventListener("abort", onClientAbort, { once: true });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // stream đã bị consumer huỷ — không còn gì để đóng.
        }
      };
      const send = (event: string, data: unknown) => {
        if (closed || abort.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
          abort.abort();
        }
      };

      try {
        await runChatTurnStream(sessionId, message, {
          onStatus: (status) => send("status", { status }),
          onDelta: (text) => send("delta", { text }),
          onReset: () => send("reset", {}),
          onDone: (meta) => {
            send("done", meta);
            close();
          },
          onError: (msg) => {
            send("error", { error: msg });
            close();
          },
        }, quotaKey, abort.signal);
      } catch (e) {
        send("error", { error: "Lỗi máy chủ khi xử lý câu hỏi." });
        close();
      } finally {
        req.signal.removeEventListener("abort", onClientAbort);
        close();
      }
    },
    cancel() {
      // Consumer (trình duyệt) bỏ đi: huỷ lượt đang chạy.
      abort.abort();
    },
  });

  return withCookie(new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  }));
}

// GET: load history for a session (used on widget reopen)
export async function GET(req: NextRequest) {
  const sessionId = req.nextUrl.searchParams.get("sessionId")?.slice(0, 64);
  const fingerprint = req.nextUrl.searchParams.get("fp")?.slice(0, 128) ?? null;
  if (!sessionId) {
    return NextResponse.json({ success: false, error: "sessionId required" }, { status: 400 });
  }
  // CHAT-IDOR: chỉ trả lịch sử khi fingerprint khớp chủ phiên.
  if (!(await sessionBelongsTo(sessionId, fingerprint))) {
    return NextResponse.json(
      { success: false, error: "Không có quyền đọc phiên chat này." },
      { status: 403 }
    );
  }
  const { loadHistory } = await import("@/lib/chat/orchestrator");
  const history = await loadHistory(sessionId);
  return NextResponse.json(
    { success: true, data: { messages: history } },
    { headers: { "cache-control": "no-store" } }
  );
}
