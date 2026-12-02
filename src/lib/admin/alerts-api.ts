export async function fetchAlertRules(): Promise<any[]> {
  const response = await fetch("/api/admin/alerts/rules");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function fetchAlertHistory(): Promise<any[]> {
  const response = await fetch("/api/admin/alerts/history");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function evaluateAlerts(ruleId?: number) {
  const url = ruleId ? `/api/admin/alerts/evaluate?ruleId=${ruleId}` : "/api/admin/alerts/evaluate";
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

export async function acknowledgeAlert(historyId: number, acknowledgedBy: string) {
  const response = await fetch(`/api/admin/alerts/${historyId}/acknowledge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acknowledgedBy }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function resetFlaggedAlerts(acknowledgedBy = "admin") {
  const response = await fetch("/api/admin/alerts/bulk-reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acknowledgedBy }),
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
