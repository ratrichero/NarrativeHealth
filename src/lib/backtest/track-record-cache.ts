// TRACK-CACHE — cache ngắn hạn cho payload công khai của track record.
//
// `/api/track-record` và bản export CSV/JSON cùng đọc một tập dữ liệu nặng
// (nhiều bảng, tới 20 000 dòng). Mỗi request công khai trước đây đều chạy lại
// toàn bộ. Cache 60 giây theo tiến trình giảm tải DB mà số liệu vẫn đủ mới
// (nguồn dữ liệu chỉ đổi mỗi ngày sau settlement). Route ghi snapshot vẫn gọi
// `readTrackRecord()` trực tiếp nên không bị cache ảnh hưởng.
import { readTrackRecord, type TrackRecordRead } from "./track-record-read";

const TTL_MS = 60_000;

let cached: { key: string; at: number; value: TrackRecordRead } | null = null;
let inFlight: { key: string; promise: Promise<TrackRecordRead> } | null = null;

/** Test-only: xoá cache giữa các test. */
export function clearTrackRecordCache(): void {
  cached = null;
  inFlight = null;
}

function cacheKey(): string {
  return process.env.LIVE_SINCE?.trim() ?? "";
}

export async function readTrackRecordCached(): Promise<TrackRecordRead> {
  // Test dùng dữ liệu mock khác nhau giữa các case → không cache.
  if (process.env.NODE_ENV === "test") return readTrackRecord();

  const key = cacheKey();
  const now = Date.now();
  if (cached && cached.key === key && now - cached.at < TTL_MS) {
    return cached.value;
  }
  if (inFlight && inFlight.key === key) return inFlight.promise;

  const promise = readTrackRecord()
    .then((value) => {
      cached = { key, at: Date.now(), value };
      return value;
    })
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  inFlight = { key, promise };
  return promise;
}
