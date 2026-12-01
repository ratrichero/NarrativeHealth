export async function fetchCoins(params?: { limit?: number; offset?: number; q?: string; narrative?: string }): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/coins", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.q) url.searchParams.set("q", params.q);
  if (params?.narrative && params.narrative !== "all") url.searchParams.set("narrative", params.narrative);
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  const total = Number(response.headers.get("X-Total-Count") || "0");
  return { items: data.data, total };
}

export async function createCoin(data: {
  symbol: string;
  name: string;
  binanceSpotSymbol?: string;
  binanceFuturesSymbol?: string;
  coingeckoId?: string;
  narrativeIds?: number[];
}) {
  const response = await fetch("/api/coins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function updateCoin(id: number, data: {
  symbol?: string;
  name?: string;
  binanceSpotSymbol?: string;
  binanceFuturesSymbol?: string;
  coingeckoId?: string;
  isActive?: boolean;
  narrativeIds?: number[];
}) {
  const response = await fetch(`/api/coins/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function deleteCoin(id: number) {
  const response = await fetch(`/api/coins/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function bulkDeleteCoins(ids: number[]) {
  const response = await fetch("/api/admin/coins/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function restoreCoin(id: number) {
  const response = await fetch(`/api/coins/${id}/restore`, { method: "POST" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export async function autoFetchCoin(symbol: string) {
  const response = await fetch(`/api/admin/autofetch?symbol=${encodeURIComponent(symbol)}`);
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}
