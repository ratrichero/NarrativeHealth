export async function fetchAlertRules(): Promise<any[]> {
  const response = await fetch("/api/admin/alerts/rules");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function fetchAlertHistory(params?: {
  limit?: number;
  offset?: number;
  q?: string;
}): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/admin/alerts/history", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.q) url.searchParams.set("q", params.q);
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return {
    items: data.data,
    total: Number(response.headers.get("X-Total-Count") || "0"),
  };
}

export async function evaluateAlerts(ruleId?: number, dryRun?: boolean) {
  const params = new URLSearchParams();
  if (ruleId) params.set("ruleId", String(ruleId));
  if (dryRun) params.set("dryRun", "1");
  const url = `/api/admin/alerts/evaluate${params.size ? `?${params}` : ""}`;
  const response = await fetch(url, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function createAlertRule(data: any) {
  const response = await fetch("/api/admin/alerts/rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function acknowledgeAlert(historyId: number) {
  const response = await fetch(`/api/admin/alerts/${historyId}/acknowledge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function resetFlaggedAlerts(ids?: number[]) {
  const response = await fetch("/api/admin/alerts/bulk-reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ids ? { ids } : {}),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data as { processed: number; acknowledgedBy: string };
}

export async function updateAlertRule(id: number, data: any) {
  const response = await fetch(`/api/admin/alerts/rules/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function deleteAlertRule(id: number) {
  const response = await fetch(`/api/admin/alerts/rules/${id}`, {
    method: "DELETE",
  });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function bulkDeleteAlerts(ids: number[]) {
  const response = await fetch("/api/admin/alerts/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}
