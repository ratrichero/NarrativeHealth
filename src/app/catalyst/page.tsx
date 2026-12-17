"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CalendarDays, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";

interface CalendarEvent {
  date: string;
  kind: "risk" | "catalyst";
  type: string;
  title: string;
  description: string | null;
  symbols: string[];
  narrative: string | null;
  riskLevel: string | null;
  source: string;
  sourceUrl: string | null;
  dateBasis: "event_date" | "published_at";
  publishedAt?: string | null;
}

interface CalendarDay {
  date: string;
  events: CalendarEvent[];
}

interface CalendarData {
  generatedAt: string;
  from: string;
  to: string;
  days: CalendarDay[];
  recent: CalendarEvent[];
  total: number;
  note: string;
}

function formatDate(dateLabel: string): string {
  const [y, m, d] = dateLabel.split("-");
  return y && m && d ? `${d}/${m}/${y}` : dateLabel;
}

function riskVariant(level: string | null): "danger" | "warning" | "neutral" {
  const normalized = (level ?? "").toLowerCase();
  if (normalized.includes("high") || normalized === "critical") return "danger";
  if (normalized.includes("medium") || normalized === "med") return "warning";
  return "neutral";
}

function EventRow({ event }: { event: CalendarEvent }) {
  return (
    <div className="flex flex-col gap-1 border-b border-slate-800/70 pb-3 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={event.kind === "risk" ? "warning" : "default"}>{event.type}</Badge>
        {event.riskLevel ? (
          <Badge variant={riskVariant(event.riskLevel)}>risk: {event.riskLevel}</Badge>
        ) : null}
        {event.symbols.length > 0 ? (
          <span className="text-xs font-mono text-cyan-300">
            {event.symbols.map((s) => `$${s}`).join(", ")}
          </span>
        ) : null}
        {event.narrative ? <span className="text-xs text-slate-400">{event.narrative}</span> : null}
      </div>
      <div className="text-sm text-slate-100">
        {event.sourceUrl ? (
          <a
            href={event.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-cyan-300 underline decoration-slate-700"
          >
            {event.title}
          </a>
        ) : (
          event.title
        )}
      </div>
      {event.description ? <p className="text-xs text-slate-400">{event.description}</p> : null}
      <span className="text-[11px] text-slate-500">
        Nguồn: {event.source}
        {event.dateBasis === "published_at" ? ` · đăng ${formatDate(event.date)}` : ""}
      </span>
    </div>
  );
}

export default function CatalystCalendarPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["catalyst-calendar"],
    queryFn: async (): Promise<CalendarData> => {
      const res = await fetch("/api/catalyst/calendar?days=30");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as CalendarData;
    },
    refetchOnWindowFocus: false,
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-9 w-72 bg-slate-800 rounded animate-pulse" />
        <div className="h-24 bg-slate-800/60 rounded-xl animate-pulse" />
        <div className="h-24 bg-slate-800/60 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[360px] text-center">
        <AlertCircle className="h-10 w-10 text-red-500 mb-3" />
        <h2 className="text-lg font-semibold text-white mb-1">Không tải được lịch catalyst</h2>
        <p className="text-sm text-slate-400 mb-4">{(error as Error).message}</p>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-2 px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg transition-colors"
        >
          <RefreshCw className="h-4 w-4" /> Thử lại
        </button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <CalendarDays className="h-6 w-6 text-cyan-400" />
        <h1 className="text-xl sm:text-2xl font-bold text-white">Catalyst Calendar</h1>
        <span className="text-xs text-slate-500">
          {formatDate(data.from)} → {formatDate(data.to)} · {data.total} sự kiện
        </span>
      </div>

      <p className="text-sm text-slate-400">{data.note}</p>

      {data.days.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-slate-500">
            Chưa có sự kiện nào trong 30 ngày tới.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.days.map((day) => (
            <Card key={day.date}>
              <CardHeader>
                <CardTitle className="text-base">{formatDate(day.date)}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {day.events.map((event, index) => (
                  <EventRow key={`${day.date}-${index}`} event={event} />
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Catalyst gần đây (7 ngày, theo ngày đăng)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.recent.length === 0 ? (
            <p className="text-sm text-slate-500">Chưa có catalyst nào được đăng trong 7 ngày qua.</p>
          ) : (
            data.recent.map((event, index) => (
              <EventRow key={`recent-${index}`} event={event} />
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
