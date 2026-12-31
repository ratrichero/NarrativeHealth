/**
 * NH-04D.1 — Regime persistence idempotency tests.
 *
 * Verifies the transaction-based identity upsert without a DB connection:
 * - advisory xact lock runs inside the transaction
 * - existing identity row is updated in place (no insert, no duplicate)
 * - no existing identity row inserts one CURRENT row after superseding others
 * - transaction failure returns null and logs the failure
 */

const txMock = {
  execute: jest.fn(),
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
};

const dbMock = {
  transaction: jest.fn(),
};

jest.mock("@/db", () => ({ db: dbMock }));

import { persistRegimeState, type PersistRegimeStateInput } from "../persistence";

const input: PersistRegimeStateInput = {
  entityType: "coin",
  entityId: 7,
  regimeState: "STABLE",
  previousState: "WEAK",
  confidence: 80,
  consecutiveCount: 2,
  healthScore: 65,
  regimeVersion: {
    algorithm_version: "p6-regime-v1",
    parameter_version: "v1",
    schema_version: "v1",
    config_hash: "hash",
  },
  snapshotVersionId: 999,
  provenance: {
    snapshot_version_id: 999,
    calculation_time: new Date("2026-12-28T00:00:00Z"),
  } as unknown as PersistRegimeStateInput["provenance"],
  qualityMetadata: {} as PersistRegimeStateInput["qualityMetadata"],
  freshnessMetadata: {} as PersistRegimeStateInput["freshnessMetadata"],
  calculationTime: new Date("2026-12-28T00:00:00Z"),
};

function mockSelectRows(rows: Array<{ id: number }>) {
  txMock.select.mockReturnValue({
    from: () => ({
      where: () => ({
        orderBy: () => ({
          limit: () => Promise.resolve(rows),
        }),
      }),
    }),
  });
}

function mockUpdate(returningRows: Array<{ id: number }>) {
  const where = jest.fn(() => ({
    returning: jest.fn().mockResolvedValue(returningRows),
  }));
  const set = jest.fn(() => ({ where }));
  txMock.update.mockReturnValue({ set });
  return { set, where };
}

function mockInsert(returningRows: Array<{ id: number }>) {
  const returning = jest.fn().mockResolvedValue(returningRows);
  const values = jest.fn(() => ({ returning }));
  txMock.insert.mockReturnValue({ values });
  return { values, returning };
}

describe("NH-04D.1 persistRegimeState", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    txMock.execute.mockResolvedValue(undefined);
    dbMock.transaction.mockImplementation(async (callback: (tx: typeof txMock) => unknown) =>
      callback(txMock)
    );
  });

  it("updates the existing identity row in place instead of inserting a duplicate", async () => {
    mockSelectRows([{ id: 5 }]);
    const { where } = mockUpdate([{ id: 5 }]);
    const insert = mockInsert([{ id: 55 }]);

    const result = await persistRegimeState(input);

    expect(result).toEqual({ id: 5 });
    expect(txMock.execute).toHaveBeenCalledTimes(1);
    // Supersede others, then update the existing row — both scoped by where.
    expect(txMock.update).toHaveBeenCalledTimes(2);
    expect(where.mock.calls.length).toBe(2);
    expect(insert.values).not.toHaveBeenCalled();
  });

  it("inserts one row when no identity row exists, after superseding CURRENT rows", async () => {
    mockSelectRows([]);
    const { where } = mockUpdate([]);
    const insert = mockInsert([{ id: 9 }]);

    const result = await persistRegimeState(input);

    expect(result).toEqual({ id: 9 });
    // One supersede update + one insert.
    expect(txMock.update).toHaveBeenCalledTimes(1);
    expect(where.mock.calls.length).toBe(1);
    expect(insert.values).toHaveBeenCalledTimes(1);
  });

  it("returns null and logs when the transaction fails", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    dbMock.transaction.mockRejectedValue(new Error("DB failure"));

    const result = await persistRegimeState(input);

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith("[P6-Regime] Persistence failure:", expect.any(Error));
    errorSpy.mockRestore();
  });
});
