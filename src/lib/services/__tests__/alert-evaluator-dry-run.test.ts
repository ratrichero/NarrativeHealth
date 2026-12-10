/**
 * Alert evaluation dry-run must not persist alert_history (and must not
 * dispatch notifications). The admin Preview button calls this path with
 * dryRun=1, so this is the write-side half of that UI test.
 */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/db", () => ({ db: { select: jest.fn() } }));
jest.mock("../alert.service", () => ({
  alertService: { getActiveRules: jest.fn(), recordAlert: jest.fn() },
}));
jest.mock("../alert-delivery.service", () => ({ dispatchAlert: jest.fn() }));

import { db } from "@/db";
import { alertService } from "../alert.service";
import { dispatchAlert } from "../alert-delivery.service";
import { evaluateAlertRules } from "../alert-evaluator.service";

const selectMock = db.select as any;
const getActiveRulesMock = alertService.getActiveRules as any;
const recordAlertMock = alertService.recordAlert as any;
const dispatchAlertMock = dispatchAlert as any;

/** Each db.select() call resolves the next queued row set, whatever chain it uses. */
let rowsQueue: unknown[][] = [];

function chain() {
  const promise = Promise.resolve(rowsQueue.shift() ?? []);
  const self: any = {
    from: () => self,
    where: () => self,
    orderBy: () => self,
    leftJoin: () => self,
    limit: () => self,
    then: (onFulfilled?: any, onRejected?: any) => promise.then(onFulfilled, onRejected),
    catch: (onRejected?: any) => promise.catch(onRejected),
    finally: (onFinally?: any) => promise.finally(onFinally),
  };
  return self;
}

/** One active health_below rule, one coin, one score under the threshold. */
function queueFiringEvaluation() {
  rowsQueue = [
    [{ date: "2026-12-03" }], // latestScoreDate()
    [{ id: 1, symbol: "BTC", name: "Bitcoin" }], // active coins
    [{ healthScore: 10, trendScore: null, derivativeScore: null }], // score
    [], // hasAlertToday() → not fired yet
  ];
}

beforeEach(() => {
  rowsQueue = [];
  selectMock.mockReset();
  selectMock.mockImplementation(() => chain());
  getActiveRulesMock.mockReset();
  getActiveRulesMock.mockResolvedValue([
    {
      id: 1,
      name: "Health below 50",
      scope: "global",
      scopeId: null,
      triggerType: "health_below",
      triggerValue: 50,
      isActive: true,
    },
  ]);
  recordAlertMock.mockReset();
  recordAlertMock.mockResolvedValue(undefined);
  dispatchAlertMock.mockReset();
  dispatchAlertMock.mockResolvedValue(1);
});

describe("evaluateAlertRules dry run", () => {
  it("báo fire nhưng không ghi alert_history và không dispatch", async () => {
    queueFiringEvaluation();

    const summary = await evaluateAlertRules({ dryRun: true });

    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(dispatchAlertMock).not.toHaveBeenCalled();
  });

  it("chạy thật vẫn ghi alert_history và dispatch", async () => {
    queueFiringEvaluation();

    const summary = await evaluateAlertRules();

    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ coinSymbol: "BTC", value: 10, threshold: 50 })
    );
    expect(dispatchAlertMock).toHaveBeenCalledTimes(1);
  });
});
