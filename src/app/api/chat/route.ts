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

export const dynamic = "force-dynamic";

// Simple in-memory rate limiter: 20 messages / minute per fingerprint
const rateBuckets = new Map<string, number[]>();
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

function isRateLimited(fingerprint: string): boolean {
  const now = Date.now();
  const bucket = (rateBuckets.get(fingerprint) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (bucket.length >= RATE_LIMIT) {
    rateBuckets.set(fingerprint, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(fingerprint, bucket);
  return false;
}

export async function POST(req: NextRequest) {
  let body: { sessionId?: string; message?: string; fingerprint?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const sessionId = body.sessionId?.slice(0, 64);
  const message = body.message?.trim().slice(0, 2000);
  const fingerprint = (body.fingerprint ?? "anon").slice(0, 128);

  if (!sessionId || !message) {
    return NextResponse.json({ success: false, error: "sessionId and message are required" }, { status: 400 });
  }

  // CHAT-RATE: khoá theo IP thật + fingerprint. Trước đây chỉ theo fingerprint
  // do client gửi nên đổi chuỗi mỗi request là bypass hoàn toàn.
  const clientIp = clientIpFromHeaders(req.headers);
  if (isRateLimited(`${clientIp}|${fingerprint}`)) {
    return NextResponse.json(
      { success: false, error: "Bạn đang gửi tin nhắn quá nhanh. Vui lòng chờ một lát." },
      { status: 429 }
    );
  }

  // CHAT-QUOTA-BYPASS: hạn mức ngày từng key theo sessionId do client sinh, nên
  // cứ đổi sessionId là có thêm 80 lượt/ngày. Khi biết IP thật (TRUST_PROXY=1
  // sau proxy) dùng IP làm khoá; không biết IP thì giữ khoá theo phiên, vì gộp
  // tất cả khách ẩn danh vào bucket "unknown" sẽ thành một hạn mức chung toàn site.
  const quotaKey = clientIp === "unknown" ? `${clientIp}|${sessionId}` : `ip:${clientIp}`;

  // CHAT-IDOR-POST: GET đối chiếu fingerprint chủ phiên, POST thì không — nếu
  // bỏ qua bước này, ai biết sessionId là ghi được vào hội thoại người khác và
  // nhận câu trả lời dựng từ lịch sử của họ. Kiểm tra TRƯỚC ensureSession để
  // không tạo/ghi đè phiên lạ.
  if (!(await sessionBelongsTo(sessionId, fingerprint))) {
    return NextResponse.json(
      { success: false, error: "Không có quyền dùng phiên chat này." },
      { status: 403 }
    );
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

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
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
