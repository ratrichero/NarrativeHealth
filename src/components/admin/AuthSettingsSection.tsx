"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, ToggleLeft, ToggleRight } from "lucide-react";

export function AuthSettingsSection() {
  const { data, isLoading } = useQuery({
    queryKey: ["auth", "settings"],
    queryFn: async () => {
      const response = await fetch("/api/auth/settings");
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as { authEnabled: boolean };
    },
  });
  const queryClient = useQueryClient();
  const toggleMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const response = await fetch("/api/auth/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as { authEnabled: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auth", "settings"] });
    },
  });

  const authEnabled = data?.authEnabled ?? false;

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-cyan-400" />
        <h3 className="text-lg font-semibold text-white">Access & Authentication</h3>
      </div>

      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-white">
                Yêu cầu đăng nhập cho người dùng
              </span>
              {toggleMutation.isError && (
                <span className="text-xs text-red-400">
                  {toggleMutation.error instanceof Error
                    ? toggleMutation.error.message
                    : "Lỗi khi lưu"}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 max-w-xl">
              Khi bật, mọi trang và API (trừ trang đăng nhập và auth APIs) sẽ yêu cầu người dùng
              đăng nhập trước khi truy cập. Khi tắt, website vẫn công khai như mặc định.
            </p>
          </div>
          <button
            type="button"
            disabled={isLoading || toggleMutation.isPending}
            onClick={() => toggleMutation.mutate(!authEnabled)}
            aria-pressed={authEnabled}
            className={`relative inline-flex h-7 w-12 flex-shrink-0 items-center rounded-full transition-colors ${
              authEnabled ? "bg-cyan-500" : "bg-slate-600"
            } disabled:opacity-50`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                authEnabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-700">
          <span className="text-xs text-slate-400">Trạng thái hiện tại:</span>
          {authEnabled ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-green-400">
              <ToggleRight className="h-3.5 w-3.5" />
              BẬT — yêu cầu đăng nhập
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-300">
              <ToggleLeft className="h-3.5 w-3.5" />
              TẮT — truy cập công khai
            </span>
          )}
          <a
            href="/admin/login"
            className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2 ml-auto"
          >
            Trang đăng nhập admin →
          </a>
        </div>
      </div>
    </div>
  );
}
