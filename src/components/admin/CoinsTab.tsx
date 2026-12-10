"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { BulkActionBar } from "@/components/admin/BulkActionBar";
import {
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
  X,
  Search,
  Download,
} from "lucide-react";
import * as coinsApi from "@/lib/admin/coins-api";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { toast } from "@/components/ui/Toast";
import { SelectAllCheckbox } from "@/components/admin/SelectAllCheckbox";
import { downloadCsvExport } from "@/lib/admin/csv";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import { useModalA11y } from "@/lib/hooks/use-modal-a11y";

export function CoinsTab() {
  const queryClient = useQueryClient();
  const [selectedNarrativeFilter, setSelectedNarrativeFilter] = useState<string>("all");
  const [coinSearchQuery, setCoinSearchQuery] = useState<string>("");
  const [selectedCoinIds, setSelectedCoinIds] = useState<number[]>([]);
  const [coinPage, setCoinPage] = useState(0);
  const coinPageSize = 50;
  const debouncedSearch = useDebouncedValue(coinSearchQuery, 300);
  const [coinModal, setCoinModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: any }>({ isOpen: false, mode: "add" });
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState<{ id: number; label: string } | null>(null);
  useModalA11y(coinModal.isOpen, () => setCoinModal({ isOpen: false, mode: "add" }));

  const { data: narratives } = useQuery({
    queryKey: ["admin", "narratives"],
    queryFn: async () => {
      const res = await fetch("/api/narratives");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
  });

  const { data: coinsResult, isLoading: coinsLoading } = useQuery({
    queryKey: ["admin", "coins", coinPage, selectedNarrativeFilter, debouncedSearch],
    queryFn: () =>
      coinsApi.fetchCoins({
        limit: coinPageSize,
        offset: coinPage * coinPageSize,
        q: debouncedSearch.trim() || undefined,
        narrative: selectedNarrativeFilter,
      }),
  });

  const coins = coinsResult?.items;
  const coinsTotal = coinsResult?.total ?? 0;
  const filteredCoins = coins || [];

  const createCoinMutation = useMutation({
    mutationFn: coinsApi.createCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      setCoinModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu coin");
    },
  });

  const updateCoinMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => coinsApi.updateCoin(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      setCoinModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu coin");
    },
  });

  const deleteCoinMutation = useMutation({
    mutationFn: coinsApi.deleteCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      toast.success("Đã tạm ẩn coin");
    },
  });

  const restoreCoinMutation = useMutation({
    mutationFn: coinsApi.restoreCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      toast.success("Đã khôi phục coin");
    },
  });

  const bulkDeleteCoinsMutation = useMutation({
    mutationFn: coinsApi.bulkDeleteCoins,
    onSuccess: (_data, ids) => {
      setSelectedCoinIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      toast.success(`Đã tạm ẩn ${ids.length} coin`);
    },
  });

  const autoFetchMutation = useMutation({
    mutationFn: coinsApi.autoFetchCoin,
    onSuccess: (data) => {
      setCoinModal({
        isOpen: true,
        mode: "add",
        data: {
          id: 0,
          symbol: data.symbol,
          name: data.name,
          binanceSpotSymbol: data.binanceSpotSymbol,
          binanceFuturesSymbol: data.binanceFuturesSymbol,
          coingeckoId: data.coingeckoId,
          hasFutures: data.hasFutures,
          isActive: true,
          narratives: [],
        },
      });
    },
  });

  return (
    <div>
      {coinModal.isOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-lg p-4 sm:p-6 w-full max-w-lg border border-slate-800 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-white">
                {coinModal.mode === "add" ? "Add Coin" : "Edit Coin"}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCoinModal({ isOpen: false, mode: "add" })}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                const narrativeIds = narratives
                  ?.filter((n: any) => formData.get(`narrative_${n.id}`) === "on")
                  .map((n: any) => n.id) || [];

                const data = {
                  symbol: formData.get("symbol") as string,
                  name: formData.get("name") as string,
                  binanceSpotSymbol: formData.get("binanceSpotSymbol") as string,
                  binanceFuturesSymbol: formData.get("binanceFuturesSymbol") as string,
                  coingeckoId: formData.get("coingeckoId") as string,
                  narrativeIds,
                  isActive: coinModal.mode === "edit" ? formData.get("isActive") === "on" : true,
                };
                if (coinModal.mode === "add") {
                  createCoinMutation.mutate(data);
                } else {
                  updateCoinMutation.mutate({ id: coinModal.data!.id, data });
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Symbol</label>
                <div className="flex gap-2">
                  <input
                    name="symbol"
                    defaultValue={coinModal.data?.symbol}
                    required
                    placeholder="e.g., BTC"
                    className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const symbolInput = document.querySelector('input[name="symbol"]') as HTMLInputElement;
                      if (symbolInput?.value) {
                        autoFetchMutation.mutate(symbolInput.value);
                      }
                    }}
                    loading={autoFetchMutation.isPending}
                  >
                    Auto Fetch
                  </Button>
                </div>
                <p className="text-xs text-slate-500 mt-1">Enter coin symbol without USDT (e.g., BTC)</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Name</label>
                <input
                  name="name"
                  defaultValue={coinModal.data?.name}
                  required
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Binance Spot Symbol</label>
                <input
                  name="binanceSpotSymbol"
                  defaultValue={coinModal.data?.binanceSpotSymbol || ""}
                  placeholder="e.g., BTCUSDT"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Binance Futures Symbol</label>
                <input
                  name="binanceFuturesSymbol"
                  defaultValue={coinModal.data?.binanceFuturesSymbol || ""}
                  placeholder="e.g., BTCUSDT"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">CoinGecko ID</label>
                <input
                  name="coingeckoId"
                  defaultValue={coinModal.data?.coingeckoId || ""}
                  placeholder="e.g., bitcoin"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-2">Narratives</label>
                <div className="space-y-2 max-h-32 overflow-y-auto">
                  {narratives?.map((n: any) => (
                    <label key={n.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name={`narrative_${n.id}`}
                        defaultChecked={coinModal.data?.narratives?.some((narr: string) => narr === n.name)}
                        className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                      />
                      <span className="text-sm text-slate-300">{n.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              {coinModal.mode === "edit" && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="isActive"
                    id="coinIsActive"
                    defaultChecked={coinModal.data?.isActive}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                  />
                  <label htmlFor="coinIsActive" className="text-sm text-slate-400">Active</label>
                </div>
              )}
              <div className="flex gap-3 justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setCoinModal({ isOpen: false, mode: "add" })}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  loading={createCoinMutation.isPending || updateCoinMutation.isPending}
                >
                  {coinModal.mode === "add" ? "Create" : "Update"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div className="p-4 border-b border-slate-800">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-semibold text-white">Coins</h3>
          <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={filteredCoins.length === 0}
            onClick={() =>
              downloadCsvExport("coins", {
                q: debouncedSearch.trim() || undefined,
              })
            }
            title="Xuất trang hiện tại ra CSV"
            className="mr-2"
          >
            <Download className="h-4 w-4 mr-1" />
            Xuất CSV
            </Button>
            <Button
              size="sm"
              onClick={() => setCoinModal({ isOpen: true, mode: "add" })}
            >
              <Plus className="h-4 w-4 mr-2" />
              Add Coin
            </Button>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <label className="block text-sm font-medium text-slate-400 mb-1">Filter by Narrative</label>
            <select
              value={selectedNarrativeFilter}
              onChange={(e) => {
                setSelectedNarrativeFilter(e.target.value);
                setCoinPage(0);
              }}
              className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
            >
              <option value="all">All Narratives</option>
              {narratives?.map((n: any) => (
                <option key={n.id} value={n.name}>
                  {n.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1">
            <label className="block text-sm font-medium text-slate-400 mb-1">Search Coins</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-500" />
              <input
                type="text"
                placeholder="Search by name or symbol..."
                value={coinSearchQuery}
                onChange={(e) => {
                  setCoinSearchQuery(e.target.value);
                  setCoinPage(0);
                }}
                className="w-full pl-10 pr-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
          </div>
        </div>
      </div>

      {coinsLoading ? (
        <div className="py-12 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : !coins || coins.length === 0 ? (
        <div className="py-12 text-center text-slate-500">
          No coins found. Click &quot;Add Coin&quot; to create one.
        </div>
      ) : filteredCoins.length === 0 ? (
        <div className="py-12 text-center text-slate-500">
          No coins match the current filters.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr className="border-b border-slate-800">
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4 w-10">
                  <SelectAllCheckbox
                    label="Chọn tất cả coins"
                    checked={Array.isArray(filteredCoins) && filteredCoins.length > 0 && selectedCoinIds.length === filteredCoins.length}
                    indeterminate={selectedCoinIds.length > 0}
                    onChange={(checked) => {
                      setSelectedCoinIds(checked ? (filteredCoins || []).map((c: any) => c.id) : []);
                    }}
                  />
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">
                  Symbol
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Name
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Binance Spot
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Binance Futures
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  CoinGecko
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Narratives
                </th>
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Status
                </th>
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredCoins.map((c: any) => (
                <tr key={c.id} className="border-b border-slate-800/50">
                  <td className="py-3 px-4 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Chọn coin ${c.symbol}`}
                      checked={selectedCoinIds.includes(c.id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedCoinIds((prev) => (prev.includes(c.id) ? prev : [...prev, c.id]));
                        } else {
                          setSelectedCoinIds((prev) => prev.filter((id) => id !== c.id));
                        }
                      }}
                    />
                  </td>
                  <td className="py-3 px-6 font-medium text-white">{c.symbol}</td>
                  <td className="py-3 px-4 text-slate-400">{c.name}</td>
                  <td className="py-3 px-4 text-sm text-slate-500">
                    {c.binanceSpotSymbol || "-"}
                  </td>
                  <td className="py-3 px-4 text-sm text-slate-500">
                    {c.binanceFuturesSymbol || "-"}
                  </td>
                  <td className="py-3 px-4 text-sm text-slate-500">
                    {c.coingeckoId || "-"}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-1">
                      {c.narratives.map((n: string) => (
                        <Badge key={n} variant="neutral" size="sm">
                          {n}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-center">
                    <Badge variant={c.isActive ? "success" : "neutral"}>
                      {c.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </td>
                  <td className="py-3 px-4 text-center">
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setCoinModal({ isOpen: true, mode: "edit", data: c })}
                      >
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      {c.isActive ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmSingle({ id: c.id, label: c.symbol })}
                          loading={deleteCoinMutation.isPending}
                          title="Soft-delete (deactivate)"
                        >
                          <Trash2 className="h-4 w-4 text-red-400" />
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => restoreCoinMutation.mutate(c.id)}
                          loading={restoreCoinMutation.isPending}
                          title="Restore coin"
                        >
                          <RefreshCw className="h-4 w-4 text-green-400" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-400">
        <span>
          Trang {coinPage + 1} · {coinsTotal} coins
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={coinPage === 0} onClick={() => setCoinPage((p) => Math.max(0, p - 1))}>
            Trước
          </Button>
          <Button size="sm" variant="secondary" disabled={(coinPage + 1) * coinPageSize >= coinsTotal} onClick={() => setCoinPage((p) => p + 1)}>
            Sau
          </Button>
        </div>
      </div>

      <BulkActionBar
        selectedCount={selectedCoinIds.length}
        actions={[
          {
            label: "Tạm ẩn coins đã chọn",
            variant: "danger",
            onClick: () => setConfirmBulk(true),
            loading: bulkDeleteCoinsMutation.isPending,
          },
        ]}
        onClear={() => setSelectedCoinIds([])}
        result={bulkDeleteCoinsMutation.data}
      />

      <ConfirmDialog
        open={confirmSingle !== null}
        title={`Tạm ẩn coin ${confirmSingle?.label ?? ""}?`}
        description="Coin sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        busy={deleteCoinMutation.isPending}
        onCancel={() => setConfirmSingle(null)}
        onConfirm={() => {
          const id = confirmSingle?.id;
          setConfirmSingle(null);
          if (id) deleteCoinMutation.mutate(id);
        }}
      />

      <ConfirmDialog
        open={confirmBulk}
        title={`Tạm ẩn ${selectedCoinIds.length} coin?`}
        description="Coin sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        typedConfirm={selectedCoinIds.length > 20 ? String(selectedCoinIds.length) : undefined}
        busy={bulkDeleteCoinsMutation.isPending}
        onCancel={() => setConfirmBulk(false)}
        onConfirm={() => {
          setConfirmBulk(false);
          bulkDeleteCoinsMutation.mutate(selectedCoinIds);
        }}
      />
    </div>
  );
}
