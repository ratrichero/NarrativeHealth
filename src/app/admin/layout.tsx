import type { ReactNode } from "react";

/**
 * Tab/filter của admin được giữ trên query string (`?tab=events`) để deep-link
 * và F5 không mất chỗ. Đọc `useSearchParams` trong client page đòi render động,
 * nên tắt prerender cho cả nhánh /admin.
 */
export const dynamic = "force-dynamic";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return children;
}
