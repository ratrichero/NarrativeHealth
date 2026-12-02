"use client";

import { useSyncExternalStore } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

export type ToastVariant = "success" | "error" | "info";

type ToastItem = {
  id: number;
  message: string;
  variant: ToastVariant;
};

/**
 * Store ngoài React để bất kỳ mutation/route nào cũng gọi được `toast.*()`
 * mà không cần provider lồng nhau. Viewport mount một lần trong Providers.
 */
let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return items;
}

export function dismissToast(id: number) {
  items = items.filter((item) => item.id !== id);
  emit();
}

function push(message: string, variant: ToastVariant, ttlMs: number) {
  const id = nextId++;
  items = [...items, { id, message, variant }];
  emit();
  if (ttlMs > 0) setTimeout(() => dismissToast(id), ttlMs);
  return id;
}

export const toast = {
  success: (message: string) => push(message, "success", 4000),
  error: (message: string) => push(message, "error", 8000),
  info: (message: string) => push(message, "info", 5000),
};

/** Message người dùng đọc được từ lỗi fetch/API bất kỳ. */
export function errorMessage(error: unknown, fallback = "Thao tác thất bại"): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

const STYLES: Record<ToastVariant, { box: string; icon: React.ReactNode }> = {
  success: {
    box: "border-emerald-800 bg-emerald-950/95 text-emerald-100",
    icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
  },
  error: {
    box: "border-red-800 bg-red-950/95 text-red-100",
    icon: <AlertCircle className="h-4 w-4 text-red-400" />,
  },
  info: {
    box: "border-slate-700 bg-slate-900/95 text-slate-100",
    icon: <Info className="h-4 w-4 text-cyan-400" />,
  },
};

export function ToastViewport() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (current.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-[100] flex w-full max-w-sm flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {current.map((item) => (
        <div
          key={item.id}
          className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm shadow-lg ${STYLES[item.variant].box}`}
        >
          <span className="mt-0.5 flex-shrink-0">{STYLES[item.variant].icon}</span>
          <span className="flex-1 break-words">{item.message}</span>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => dismissToast(item.id)}
            className="mt-0.5 flex-shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
