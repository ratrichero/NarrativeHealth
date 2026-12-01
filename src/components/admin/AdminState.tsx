"use client";

import { Loader2 } from "lucide-react";

export function AdminLoading({ label = "Đang tải…" }: { label?: string }) {
  return (
    <div className="py-8 text-center">
      <Loader2 className="h-6 w-6 animate-spin text-cyan-500 mx-auto" />
      <p className="mt-2 text-xs text-slate-500">{label}</p>
    </div>
  );
}

export function AdminError({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
      {message}
    </div>
  );
}
