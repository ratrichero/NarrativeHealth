import type { Metadata } from "next";
import { DashboardView } from "./dashboard-view";
import { getDashboardDataCached } from "@/lib/dashboard/get-dashboard-data";
import { Card, CardContent } from "@/components/ui/Card";
import Link from "next/link";
import { AlertCircle } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Morning Report — Crypto Narrative Health",
  description:
    "Báo cáo buổi sáng: sức khoẻ narrative, coin mạnh/yếu nhất và các pick LONG/SHORT kèm vùng entry, TP, SL.",
  openGraph: {
    title: "Morning Report — Crypto Narrative Health",
    description:
      "Sức khoẻ narrative, coin mạnh/yếu nhất và các pick LONG/SHORT kèm vùng entry, TP, SL.",
    type: "website",
  },
};

export default async function DashboardPage() {
  let dashboard;
  try {
    dashboard = await getDashboardDataCached();
  } catch (error) {
    console.error("Dashboard SSR error:", error);
  }

  if (dashboard) {
    return <DashboardView initialDashboard={dashboard} />;
  }

  return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
        <AlertCircle className="h-12 w-12 text-red-500 mb-4" />
        <h2 className="text-xl font-semibold text-white mb-2">Failed to load dashboard</h2>
        <p className="text-slate-400 mb-4">Không tải được dữ liệu dashboard.</p>
        <Link
          href="/"
          className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg transition-colors"
        >
          Thử lại
        </Link>
        <Card className="mt-4 max-w-lg">
          <CardContent className="text-xs text-slate-500">
            Nếu lỗi lặp lại, kiểm tra kết nối DB và trạng thái scheduler ở trang Admin.
          </CardContent>
        </Card>
      </div>
  );
}
