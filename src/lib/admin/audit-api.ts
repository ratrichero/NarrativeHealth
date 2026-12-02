export async function fetchAuditLog(params?: {
  entityType?: string;
  action?: string;
  actor?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/admin/audit-log", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.entityType) url.searchParams.set("entityType", params.entityType);
  if (params?.action) url.searchParams.set("action", params.action);
  if (params?.actor) url.searchParams.set("actor", params.actor);
  if (params?.q) url.searchParams.set("q", params.q);
  const response = await fetch(url.toString());
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  const total = Number(response.headers.get("X-Total-Count") || "0");
  return { items: result.data, total };
}
