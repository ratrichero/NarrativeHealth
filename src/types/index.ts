// Dashboard Types
import type { P3IntelligenceViewModel } from "@/lib/types/p3-intelligence";
import type { P3IntelligenceHistoryViewModel } from "@/lib/types/p3-intelligence-history";
import type { P4DecisionSupportViewModel } from "@/lib/p4/types";
import type { P5DecisionRecord, P5ActionDecisionReadViewModel } from "@/lib/p5/types";

export type { P3IntelligenceViewModel, P3IntelligenceHistoryViewModel, P4DecisionSupportViewModel, P5DecisionRecord, P5ActionDecisionReadViewModel };

export interface DashboardData {
  date: string;
  /** Business date of the rows actually displayed (freshest with data). */
  dataAsOf?: string;
  /** True when dataAsOf is older than today's business date. */
  dataIsStale?: boolean;
  narratives: NarrativeSummary[];
  sourceStatus: SourceStatusSummary;
  topMovers: CoinMover[];
  weakestCoins: CoinMover[];
  alertCount: number;
  /** 3–5 thay đổi đáng chú ý (narrative, cụm radar, catalyst) cho khối digest. */
  digest?: DashboardDigestItem[];
  /** Pick còn PENDING trong 14 ngày gần nhất kèm diễn biến giá. */
  openPicks?: OpenPick[];
  /** Số pick bị ẩn vì giá lệch bất thường so với entry (nghi đổi đơn vị giá). */
  openPicksAnomalies?: number;
  /** Kết quả các pick đã chốt trong cùng cửa sổ 14 ngày. */
  openPickOutcomes?: OpenPickOutcomes;
  lastUpdate: string;
}

export interface OpenPickOutcomes {
  tp1: number;
  tp2: number;
  sl: number;
  expired: number;
  total: number;
}

export interface DashboardDigestItem {
  kind: "narrative" | "cluster" | "catalyst";
  text: string;
  href: string;
}

export interface OpenPick {
  /** Có khi pick được nạp từ DB; dùng để ghép với watchlist. */
  coinId?: number;
  dataDate: string;
  symbol: string;
  direction: string;
  entryMid: number | null;
  currentPrice: number | null;
  /** % giá hiện tại so với entry (âm = đang dưới entry). */
  pctFromEntry: number | null;
  /** Lãi/lỗ theo hướng pick: BEARISH đảo dấu pctFromEntry. */
  pnlPct: number | null;
  /** % còn lại tới TP1 (theo giá hiện tại). */
  tp1Pct: number | null;
  /** % tới stop-loss (theo giá hiện tại). */
  slPct: number | null;
  daysOpen: number;
  /** Số ngày còn lại trước khi cửa sổ 14 ngày đóng (0 = hết hạn). */
  expiresInDays: number;
  /** |% so entry| ≥ 25 trong ≤14 ngày — hiển thị cảnh báo, không tô như lãi thật. */
  largeMove?: boolean;
}

export interface NarrativeSummary {
  id: number;
  name: string;
  healthScore: number | null;
  previousScore: number | null;
  scoreChange: number | null;
  status: HealthStatus | null;
  coinCount: number;
  topCoin: CoinBasic | null;
  weakestCoin: CoinBasic | null;
  avgConfidence: number | null;
  signal: RecommendationSignal | null;
  weightingMethod?: 'market_cap' | 'equal';
}

export interface CoinBasic {
  id: number;
  symbol: string;
  name: string;
  healthScore: number;
}

export interface CoinMover {
  id: number;
  symbol: string;
  name: string;
  healthScore: number;
  scoreChange: number;
  narrativeId: number | null;
  narrativeName: string | null;
  /** PA-A: shown as relative strength/weakness, not a genuine directional signal. */
  watchOnly?: boolean;
}

export interface SourceStatusSummary {
  binanceSpot: SourceState;
  binanceFutures: SourceState;
  coingecko: SourceState;
  lastUpdate: string;
}

export interface SourceState {
  status: 'OK' | 'PARTIAL' | 'FAILED';
  lastSuccess: string | null;
  recordsCollected: number;
}

// Health & Scoring Types
export type HealthStatus = 'STRONG' | 'HEALTHY' | 'NEUTRAL' | 'CAUTION' | 'WEAK';
export type RecommendationSignal = 'STRONG_WATCH' | 'WATCH' | 'OBSERVE' | 'CAUTION' | 'WEAK';

export interface ScoreBreakdown {
  trend: number;
  derivative: number;
  volume: number;
  momentum: number;
}

export interface TrendDetail {
  price: number;
  ema20: number;
  ema50: number;
  ema200: number;
  price_vs_ema20: boolean;
  price_vs_ema50: boolean;
  price_vs_ema200: boolean;
  ema20_vs_ema50: boolean;
  ema50_vs_ema200: boolean;
  score_breakdown: Record<string, number>;
}

export interface DerivativeDetail {
  oi_current: number | null;
  oi_prev: number | null;
  oi_change_pct: number;
  funding_rate: number | null;
  oi_component: number;
  funding_component: number;
  accumulation_bonus: number;
  no_futures: boolean;
}

export interface VolumeDetail {
  volume_current: number;
  volume_ma20: number;
  volume_ratio: number;
  days_used: number;
}

export interface MomentumDetail {
  roc_14: number;
  atr_14: number;
  atr_pct: number;
  roc_component: number;
  atr_component: number;
}

// Narrative Detail Types
export interface NarrativeDetail {
  id: number;
  name: string;
  description: string | null;
  isActive: boolean;
  healthScore: number;
  previousScore: number | null;
  scoreChange: number | null;
  status: HealthStatus;
  avgConfidence: number | null;
  coins: CoinInNarrative[];
  healthHistory: HealthHistoryPoint[];
  /** Latest VALID P3 Intelligence artifact for this narrative, or null. */
  p3Intelligence: P3IntelligenceViewModel | null;
  /** Same-identity P3 historical series + trend, or null when unavailable. */
  p3IntelligenceHistory: P3IntelligenceHistoryViewModel | null;
  /** P4 Decision Support ViewModel (read-time derived), or null when unavailable. */
  p4DecisionSupport: P4DecisionSupportViewModel | null;
  /** P5 Decision Record from the frozen pipeline, or null when unavailable. */
  p5Decision: P5DecisionRecord | null;
  /** P5 Action Decision read model (derived from persisted artifact), or null. */
  p5ActionDecision: P5ActionDecisionReadViewModel | null;
}

export interface CoinInNarrative {
  id: number;
  symbol: string;
  name: string;
  healthScore: number;
  scoreChange: number | null;
  status: HealthStatus;
  signal: RecommendationSignal;
  reason: string;
  confidenceScore: number | null;
  trendScore: number | null;
  derivativeScore: number | null;
  volumeScore: number | null;
  momentumScore: number | null;
}

export interface HealthHistoryPoint {
  date: string;
  score: number;
}

// Coin Detail Types
export interface CoinDetail {
  id: number;
  symbol: string;
  name: string;
  binanceSpotSymbol: string | null;
  binanceFuturesSymbol: string | null;
  coingeckoId: string | null;
  hasFutures: boolean;
  isActive: boolean;
  narratives: { id: number; name: string; isPrimary: boolean }[];
  currentHealth: {
    healthScore: number;
    previousScore: number | null;
    scoreChange: number | null;
    status: HealthStatus;
    confidenceScore: number | null;
  } | null;
  features: {
    trendScore: number | null;
    derivativeScore: number | null;
    volumeScore: number | null;
    momentumScore: number | null;
    trendDetail: TrendDetail | null;
    derivativeDetail: DerivativeDetail | null;
    volumeDetail: VolumeDetail | null;
    momentumDetail: MomentumDetail | null;
  } | null;
  recommendation: {
    signal: RecommendationSignal;
    reason: string;
    reasonBreakdown: Record<string, string> | null;
  } | null;
  healthHistory: HealthHistoryPoint[];
  priceHistory: PriceHistoryPoint[];
  metrics: CoinMetricsData | null;
}

export interface PriceHistoryPoint {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CoinMetricsData {
  openInterest: number | null;
  fundingRate: number | null;
  marketCap: number | null;
  fullyDilutedValuation: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
}

// Watchlist Types
export interface WatchlistItem {
  id: number;
  coinId: number;
  symbol: string;
  name: string;
  note: string | null;
  priority: number;
  healthScore: number | null;
  scoreChange: number | null;
  status: HealthStatus | null;
  signal: RecommendationSignal | null;
  confidenceScore: number | null;
  /** Pick PENDING đang mở cho coin này, nếu có (ghép từ open picks). */
  pendingPick?: {
    direction: string;
    dataDate: string;
    pnlPct: number | null;
    daysOpen: number;
  } | null;
}

// Admin Types
export interface AdminNarrative {
  id: number;
  name: string;
  description: string | null;
  isActive: boolean;
  coinCount: number;
  createdAt: string;
}

export interface AdminCoin {
  id: number;
  symbol: string;
  name: string;
  binanceSpotSymbol: string | null;
  binanceFuturesSymbol: string | null;
  coingeckoId: string | null;
  hasFutures: boolean;
  isActive: boolean;
  narratives: string[];
  createdAt: string;
}

export interface ConfigItem {
  id: number;
  configType: string;
  configKey: string;
  configValue: unknown;
  version: number;
  isActive: boolean;
  description: string | null;
}

// Refresh Status Types
export interface RefreshStatus {
  jobId: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  progress: number;
  message: string;
  startedAt: string | null;
  completedAt: string | null;
}

// API Response Types
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}
