export async function fetchNarratives(params?: {
  limit?: number;
  offset?: number;
  q?: string;
  status?: "active" | "inactive";
}): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/admin/narratives", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.q) url.searchParams.set("q", params.q);
  if (params?.status) url.searchParams.set("status", params.status);
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return {
    items: data.data,
    total: Number(response.headers.get("X-Total-Count") || "0"),
  };
}

export async function createNarrative(data: { name: string; description?: string }) {
  const response = await fetch("/api/admin/narratives", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function updateNarrative(
  id: number,
  data: { name?: string; description?: string; isActive?: boolean }
) {
  const response = await fetch(`/api/admin/narratives/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function deleteNarrative(id: number) {
  const response = await fetch(`/api/admin/narratives/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function restoreNarrative(id: number) {
  const response = await fetch(`/api/narratives/${id}/restore`, { method: "POST" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function bulkDeleteNarratives(ids: number[]) {
  const response = await fetch("/api/admin/narratives/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function refreshNarrativeData(narrativeId: number): Promise<{
  message: string;
  coinsProcessed: number;
  totalCoins: number;
  duration: number;
}> {
  const response = await fetch(`/api/refresh/narrative/${narrativeId}`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}
