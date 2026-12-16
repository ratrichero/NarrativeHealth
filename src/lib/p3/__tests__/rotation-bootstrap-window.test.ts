/**
 * P3-16 bootstrap reset after a data gap: bootstrapPhase must follow VALID
 * artifacts inside the active window, not the whole history. Otherwise a
 * narrative with old artifacts stays NORMAL with no in-window breadthMomentum
 * and can never create a new artifact.
 */

jest.mock("@/db", () => ({
  db: { select: jest.fn() },
}));

import { db } from "@/db";
import { prepareRotationInputs } from "../preparation";
import type { P3Constituent } from "../context";

const CONSTITUENTS: P3Constituent[] = [
  { coinId: 4, membershipState: "ELIGIBLE", availabilityState: "VALID", inputManifest: {} },
  { coinId: 5, membershipState: "ELIGIBLE", availabilityState: "VALID", inputManifest: {} },
  { coinId: 11, membershipState: "ELIGIBLE", availabilityState: "VALID", inputManifest: {} },
];

function setup(historicalBreadthRows: unknown[]) {
  const findResults: unknown[][] = [
    // 1. narrative_health
    [
      { date: "2026-12-15", healthScore: 50 },
      { date: "2026-12-22", healthScore: 55 },
    ],
    // 2. VALID artifacts inside the active window
    historicalBreadthRows,
    // 3. volume, 4. OI, 5. price
    [],
    [],
    [],
  ];
  let call = 0;
  (db as unknown as { select: jest.Mock }).select.mockImplementation(() => {
    const rows = findResults[call++] ?? [];
    return {
      from: () => ({
        where: () => ({
          orderBy: () => rows,
          limit: () => rows,
        }),
      }),
    };
  });
}

describe("P3 rotation bootstrap follows in-window artifacts", () => {
  const windowEnd = new Date("2026-12-23T00:00:00Z");

  beforeEach(() => {
    (db as unknown as { select: jest.Mock }).select.mockReset();
  });

  it("no VALID artifact in window → FIRST_RUN (even if old artifacts exist)", async () => {
    setup([]);
    const result = await prepareRotationInputs(1, windowEnd, CONSTITUENTS, 50);
    expect(result.bootstrapPhase).toBe("FIRST_RUN");
    expect(result.firstRun).toBe(true);
  });

  it("one VALID artifact in window → SECOND_RUN", async () => {
    setup([{ windowEnd: "2026-12-22 00:00:00", breadth: "0.5" }]);
    const result = await prepareRotationInputs(1, windowEnd, CONSTITUENTS, 50);
    expect(result.bootstrapPhase).toBe("SECOND_RUN");
  });

  it("two VALID artifacts in window → NORMAL", async () => {
    setup([
      { windowEnd: "2026-12-21 00:00:00", breadth: "0.5" },
      { windowEnd: "2026-12-22 00:00:00", breadth: "0.6" },
    ]);
    const result = await prepareRotationInputs(1, windowEnd, CONSTITUENTS, 50);
    expect(result.bootstrapPhase).toBe("NORMAL");
  });
});
