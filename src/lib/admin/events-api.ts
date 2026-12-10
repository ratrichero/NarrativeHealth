export async function fetchEvents(params?: {
  coinId?: number;
  narrativeId?: number;
  status?: string;
  riskLevel?: string;
  eventType?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/events", window.location.origin);
  if (params?.coinId) url.searchParams.set("coinId", String(params.coinId));
  if (params?.narrativeId) url.searchParams.set("narrativeId", String(params.narrativeId));
  if (params?.status) url.searchParams.set("status", params.status);
  if (params?.riskLevel && params.riskLevel !== "all") url.searchParams.set("riskLevel", params.riskLevel);
  if (params?.eventType && params.eventType !== "all") url.searchParams.set("eventType", params.eventType);
  if (params?.q) url.searchParams.set("q", params.q);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  const total = Number(response.headers.get("X-Total-Count") || "0");
  return { items: data.data, total };
}

export async function fetchEventTypes(): Promise<string[]> {
  const response = await fetch("/api/events/facets");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

export async function createEvent(data: any) {
  const response = await fetch("/api/admin/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function updateEvent(id: number, data: any) {
  const response = await fetch(`/api/admin/events/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function deactivateEvent(id: number) {
  const response = await fetch(`/api/admin/events/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function restoreEvent(id: number) {
  const response = await fetch(`/api/admin/events/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive: true }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function bulkDeleteEvents(ids: number[]) {
  const response = await fetch("/api/admin/events/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function syncTokenUnlocks() {
  const response = await fetch("/api/admin/events/sync-unlocks", { method: "POST" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}
