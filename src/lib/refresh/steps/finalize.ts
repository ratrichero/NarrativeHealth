/**
 * Refresh step 2 — build global source-status rows and the scheduler-log
 * details written when the pipeline finishes.
 */

import {
  buildDerivativeDegradedMessage,
  summarizeCoverage,
  type DerivativeCoverage,
} from "@/lib/p6/ingestion/source-degradation";

export type GlobalSourceState = "OK" | "PARTIAL" | "FAILED";

export interface GlobalSourceStatusRow {
  source: "binance_spot" | "binance_futures" | "coingecko";
  status: GlobalSourceState;
  lastAttempt: Date;
  lastSuccess: Date | null;
  recordsCollected: number;
  errorMessage: string | null;
}

export interface BuildGlobalSourceStatusRowsInput {
  activeCoins: Array<{ binanceSpotSymbol?: string | null; coingeckoId?: string | null }>;
  coinsProcessed: number;
  derivativeCoverage: DerivativeCoverage;
  now?: Date;
}

export function buildGlobalSourceStatusRows(
  input: BuildGlobalSourceStatusRowsInput
): GlobalSourceStatusRow[] {
  const now = input.now ?? new Date();
  const spotOk = input.activeCoins.some((coin) => coin.binanceSpotSymbol);
  const coingeckoOk = input.activeCoins.some((coin) => coin.coingeckoId);
  const futuresStatus: GlobalSourceState = input.derivativeCoverage.blocked
    ? "FAILED"
    : input.derivativeCoverage.degraded
      ? "PARTIAL"
      : "OK";
  const futuresErrorMessage = input.derivativeCoverage.degraded
    ? buildDerivativeDegradedMessage(input.derivativeCoverage)
    : null;

  return [
    {
      source: "binance_spot",
      status: spotOk ? "OK" : "FAILED",
      lastAttempt: now,
      lastSuccess: spotOk ? now : null,
      recordsCollected: input.coinsProcessed,
      errorMessage: null,
    },
    {
      source: "binance_futures",
      status: futuresStatus,
      lastAttempt: now,
      lastSuccess: futuresStatus === "OK" ? now : null,
      recordsCollected: input.derivativeCoverage.ok,
      errorMessage: futuresErrorMessage,
    },
    {
      source: "coingecko",
      status: coingeckoOk ? "OK" : "FAILED",
      lastAttempt: now,
      lastSuccess: coingeckoOk ? now : null,
      recordsCollected: input.coinsProcessed,
      errorMessage: null,
    },
  ];
}

export interface P6DownstreamErrorSummary {
  entityType: "coin" | "narrative" | "pipeline";
  entityId: number | null;
  stage: string;
  message: string;
}

export interface P6DownstreamCompletionDetails {
  /**
   * OK = every processed entity/stage completed; PARTIAL = pipeline kept going
   * (PD-E2) but some entities/stages failed; FAILED = P6 could not process the
   * run (pipeline error or P6-03 snapshot generation failure).
   */
  status: "OK" | "PARTIAL" | "FAILED";
  regimeCount?: number;
  warningCount?: number;
  summaryCount?: number;
  entityCount?: number;
  succeededEntityCount?: number;
  failedEntityCount?: number;
  /** Total failures (snapshot + downstream). failures[] holds a bounded sample. */
  failureCount?: number;
  failures?: P6DownstreamErrorSummary[];
  error?: string;
}

export interface BuildRefreshCompletionDetailsInput {
  errors: string[];
  businessDate: string;
  derivativeCoverage: DerivativeCoverage;
  scope?: string;
  /** NH-04D.1: P6 downstream is non-blocking (PD-E2), so record its outcome explicitly. */
  p6Downstream?: P6DownstreamCompletionDetails;
}

export function buildRefreshCompletionDetails(
  input: BuildRefreshCompletionDetailsInput
): Record<string, unknown> {
  return {
    errors: input.errors,
    scope: input.scope ?? "global",
    indicator: {
      businessDate: input.businessDate,
      note: "Indicator tracking moved into per-coin processor (P6-PERF-03)",
    },
    dataQuality: summarizeCoverage(input.derivativeCoverage),
    ...(input.p6Downstream ? { p6Downstream: input.p6Downstream } : {}),
  };
}
