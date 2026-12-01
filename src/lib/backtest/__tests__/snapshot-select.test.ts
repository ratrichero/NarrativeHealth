// SNAPSHOT-02 — khoá LẠI đúng cột mà health đọc.
//
// `/api/health/track-record` bị uptime monitor gọi liên tục, nên chỗ nào chỉ cần
// NGÀY thì không được kéo `payload` (full JSON track record) về. Test này dùng
// `db` giả ghi lại tham số `select(...)`: nếu một lần refactor nào đó đổi
// `readSnapshotDays`/`readSnapshotFreshness` về `select()` hoặc thêm lại
// `payload`, test đỏ ngay — suite Postgres không bắt được chuyện này vì nó chỉ
// kiểm kết quả, không kiểm thứ được đọc lên.

const selectCalls: unknown[] = [];
let rows: unknown[] = [];

jest.mock("@/db", () => ({
  get db() {
    return {
      select: (selection?: unknown) => {
        selectCalls.push(selection);
        const builder = {
          from: () => builder,
          orderBy: () => builder,
          limit: () => Promise.resolve(rows),
        };
        return builder;
      },
    };
  },
}));

import { trackRecordSnapshots } from "@/db/schema";
import {
  listSnapshotGaps,
  readSnapshotDays,
  readSnapshotEntries,
  readSnapshotFreshness,
} from "../snapshot-store";

const DAY_ONE = "2026-11-20";
const DAY_TWO = "2026-11-21";

/** Chỉ đọc cột `day` — đúng một key, và key đó phải là `day`. */
function expectDayOnly(selection: unknown) {
  expect(selection).toBeDefined();
  expect(selection).not.toBeNull();
  expect(typeof selection).toBe("object");
  expect(Object.keys(selection as Record<string, unknown>)).toEqual(["day"]);
  expect(selection).not.toHaveProperty("payload");
  expect((selection as Record<string, unknown>).day).toBe(
    trackRecordSnapshots.day
  );
}

beforeEach(() => {
  selectCalls.length = 0;
  rows = [];
});

describe("readSnapshotDays", () => {
  it("chỉ select cột day", async () => {
    rows = [{ day: DAY_TWO }, { day: DAY_ONE }];
    await readSnapshotDays();

    expect(selectCalls).toHaveLength(1);
    expectDayOnly(selectCalls[0]);
  });

  it("trả ngày theo thứ tự tăng dần", async () => {
    // DB trả mới nhất trước (orderBy desc); hàm đảo lại để caller đọc tip = cuối.
    rows = [{ day: DAY_TWO }, { day: DAY_ONE }];
    await expect(readSnapshotDays()).resolves.toEqual([DAY_ONE, DAY_TWO]);
  });
});

describe("readSnapshotFreshness", () => {
  it("chỉ select cột day", async () => {
    rows = [{ day: DAY_TWO }];
    await readSnapshotFreshness({ today: "2026-11-22" });

    expect(selectCalls).toHaveLength(1);
    expectDayOnly(selectCalls[0]);
  });

  it("vẫn trả được kết quả đánh giá từ cột day", async () => {
    rows = [{ day: DAY_TWO }];
    const latest = await readSnapshotFreshness({ today: "2026-11-22" });

    expect(latest.tipDay).toBe(DAY_TWO);
    expect(latest.expectedDay).toBe(DAY_TWO);
    expect(latest.ageDays).toBe(0);
    expect(latest.stale).toBe(false);
  });
});

describe("listSnapshotGaps", () => {
  it("khi không truyền sẵn days cũng chỉ đọc cột day", async () => {
    rows = [{ day: DAY_TWO }, { day: DAY_ONE }];
    const report = await listSnapshotGaps({ today: "2026-11-24" });

    expect(selectCalls).toHaveLength(1);
    expectDayOnly(selectCalls[0]);
    expect(report.tip).toBe(DAY_TWO);
    // Mọi ngày đã đóng từ bản chốt đầu tiên trở đi mà chưa có dòng đều bị báo.
    expect(report.missing).toEqual(["2026-11-22", "2026-11-23"]);
  });

  it("truyền sẵn days thì không đọc DB", async () => {
    const report = await listSnapshotGaps({
      today: "2026-11-24",
      days: [DAY_ONE, DAY_TWO],
    });

    expect(selectCalls).toHaveLength(0);
    expect(report.tip).toBe(DAY_TWO);
  });
});

describe("readSnapshotEntries", () => {
  it("vẫn select cả dòng — payload cần cho việc kiểm hash", async () => {
    // Đối chứng: nếu ai đó "tối ưu" luôn hàm này thì payload biến mất khỏi
    // chuỗi kiểm, không phải chỉ mất băng thông.
    rows = [];
    await readSnapshotEntries();

    expect(selectCalls).toHaveLength(1);
    expect(selectCalls[0]).toBeUndefined();
  });
});
