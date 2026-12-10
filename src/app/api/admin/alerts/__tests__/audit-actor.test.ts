import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/lib/services/alert.service", () => ({
  alertService: {
    acknowledgeAlert: jest.fn(),
    acknowledgeAlerts: jest.fn(),
    acknowledgeAllUnacknowledged: jest.fn(),
  },
}));
jest.mock("@/lib/services/alert-evaluator.service", () => ({
  evaluateAlertRules: jest.fn(),
  evaluateSingleRule: jest.fn(),
}));
jest.mock("@/lib/auth/guard", () => ({ actorFromRequest: jest.fn() }));
jest.mock("@/lib/admin/audit", () => ({ recordAdminAudit: jest.fn() }));

import { alertService } from "@/lib/services/alert.service";
import {
  evaluateAlertRules,
  evaluateSingleRule,
} from "@/lib/services/alert-evaluator.service";
import { actorFromRequest } from "@/lib/auth/guard";
import { recordAdminAudit } from "@/lib/admin/audit";

const alertMock = alertService as any;
const evaluatorMock = { evaluateAlertRules, evaluateSingleRule } as any;
const actorMock = actorFromRequest as jest.MockedFunction<typeof actorFromRequest>;
const auditMock = recordAdminAudit as jest.MockedFunction<typeof recordAdminAudit>;

beforeEach(() => {
  actorMock.mockReset();
  actorMock.mockResolvedValue("ops@example.com");
  auditMock.mockReset();
  auditMock.mockResolvedValue();
  (alertMock.acknowledgeAlert as jest.Mock).mockReset();
  (alertMock.acknowledgeAlert as jest.Mock).mockImplementation(() => Promise.resolve());
  (alertMock.acknowledgeAlerts as jest.Mock).mockReset();
  (alertMock.acknowledgeAlerts as jest.Mock).mockImplementation(() => Promise.resolve(2));
  (alertMock.acknowledgeAllUnacknowledged as jest.Mock).mockReset();
  (alertMock.acknowledgeAllUnacknowledged as jest.Mock).mockImplementation(() => Promise.resolve(3));
  (evaluatorMock.evaluateAlertRules as jest.Mock).mockReset();
  (evaluatorMock.evaluateAlertRules as jest.Mock).mockImplementation(() =>
    Promise.resolve({
      rulesEvaluated: 2,
      coinsChecked: 5,
      alertsFired: 1,
      alertsDispatched: 1,
      errors: ["rule 3: boom"],
      outcomes: [],
    })
  );
  (evaluatorMock.evaluateSingleRule as jest.Mock).mockReset();
  (evaluatorMock.evaluateSingleRule as jest.Mock).mockImplementation(() =>
    Promise.resolve({ ruleId: 9, ruleName: "Rule 9", fired: false })
  );
});

describe("alerts acknowledge actor", () => {
  it("uses actor from session and records an audit row", async () => {
    const { POST } = await import("../[id]/acknowledge/route");
    const req = new NextRequest("http://localhost/api/admin/alerts/5/acknowledge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const res = await POST(req, { params: Promise.resolve({ id: "5" }) });
    expect(res.status).toBe(200);
    expect(alertMock.acknowledgeAlert).toHaveBeenCalledWith(5, "ops@example.com");
    expect(auditMock).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: "acknowledge",
        entityType: "alert_history",
        entityId: 5,
        actor: "ops@example.com",
      })
    );
  });
});

describe("alerts bulk-reset actor", () => {
  it("uses actor from session for selected ids and audits the scope", async () => {
    const { POST } = await import("../bulk-reset/route");
    const req = new NextRequest("http://localhost/api/admin/alerts/bulk-reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [1, 2] }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(alertMock.acknowledgeAlerts).toHaveBeenCalledWith([1, 2], "ops@example.com");
    const body = await res.json();
    expect(body.data.acknowledgedBy).toBe("ops@example.com");
    expect(auditMock).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: "bulk_acknowledge",
        entityType: "alert_history",
        actor: "ops@example.com",
        detail: expect.objectContaining({ scope: "selected", ids: [1, 2], processed: 2 }),
      })
    );
  });

  it("uses actor from session for all unacknowledged and audits the all scope", async () => {
    const { POST } = await import("../bulk-reset/route");
    const req = new NextRequest("http://localhost/api/admin/alerts/bulk-reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(alertMock.acknowledgeAllUnacknowledged).toHaveBeenCalledWith("ops@example.com");
    const body = await res.json();
    expect(body.data.acknowledgedBy).toBe("ops@example.com");
    expect(auditMock).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: "bulk_acknowledge",
        entityType: "alert_history",
        detail: expect.objectContaining({ scope: "all", ids: null, processed: 3 }),
      })
    );
  });
});

describe("alerts evaluate audit", () => {
  it("audits a dry-run evaluation without claiming writes", async () => {
    const { POST } = await import("../evaluate/route");
    const req = new NextRequest("http://localhost/api/admin/alerts/evaluate?dryRun=1", {
      method: "POST",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);

    expect(auditMock).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: "evaluate",
        entityType: "alert_rule",
        entityId: null,
        detail: expect.objectContaining({
          dryRun: true,
          rulesEvaluated: 2,
          alertsFired: 1,
          errors: 1,
        }),
      })
    );
  });

  it("audits a single-rule evaluation with that rule id", async () => {
    const { POST } = await import("../evaluate/route");
    const req = new NextRequest("http://localhost/api/admin/alerts/evaluate?ruleId=9", {
      method: "POST",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);

    expect(auditMock).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: "evaluate",
        entityType: "alert_rule",
        entityId: 9,
        detail: expect.objectContaining({ dryRun: false, fired: false }),
      })
    );
  });
});
