/**
 * Refresh step 1 — process every active coin with bounded concurrency and
 * aggregate results for logging, scheduler details and the data-quality gate.
 */

import { pMap } from "@/lib/utils/p-map";
import {
  buildDerivativeDegradedMessage,
  evaluateDerivativeCoverage,
  type DerivativeCoverage,
} from "@/lib/p6/ingestion/source-degradation";

export const REFRESH_COIN_CONCURRENCY = 6;

export interface RefreshCoinOutcome {
  symbol: string;
  success: boolean;
  error?: string | null;
  futuresConfigured?: boolean;
  futuresOk?: boolean;
}

export interface RunCoinProcessingStepOptions<TCoin> {
  activeCoins: TCoin[];
  processCoin: (coin: TCoin) => Promise<RefreshCoinOutcome>;
  concurrency?: number;
  now?: () => number;
  logger?: Pick<Console, "log" | "warn">;
}

export interface CoinProcessingStepResult {
  coinResults: RefreshCoinOutcome[];
  coinsProcessed: number;
  errors: string[];
  derivativeCoverage: DerivativeCoverage;
  durationSeconds: number;
}

export async function runCoinProcessingStep<TCoin>(
  options: RunCoinProcessingStepOptions<TCoin>
): Promise<CoinProcessingStepResult> {
  const {
    activeCoins,
    processCoin,
    concurrency = REFRESH_COIN_CONCURRENCY,
    now = Date.now,
    logger = console,
  } = options;

  const startedAt = now();
  const coinResults = await pMap(activeCoins, (coin) => processCoin(coin), { concurrency });
  const durationSeconds = Math.round((now() - startedAt) / 1000);

  let coinsProcessed = 0;
  const errors: string[] = [];
  for (const result of coinResults) {
    if (result.success) {
      coinsProcessed += 1;
    } else {
      errors.push(`${result.symbol}: ${result.error || "Unknown error"}`);
    }
  }

  logger.log(
    `[P6-PERF-03] Coin processing: ${coinsProcessed}/${activeCoins.length} succeeded in ${durationSeconds}s (concurrency=${concurrency})`
  );

  const derivativeCoverage = evaluateDerivativeCoverage(
    coinResults.map((result) => ({
      symbol: result.symbol,
      futuresConfigured: result.futuresConfigured === true,
      futuresOk: result.futuresOk === true,
    }))
  );
  if (derivativeCoverage.degraded) {
    logger.warn(`[DATA-QUALITY] ${buildDerivativeDegradedMessage(derivativeCoverage)}`);
  }

  return { coinResults, coinsProcessed, errors, derivativeCoverage, durationSeconds };
}
