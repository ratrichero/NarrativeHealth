export async function recordAllRadarCohorts(
  options: { intervalMinutes?: number; mode?: CohortMode | string } = {}
): Promise<CohortRunResult> {
  const mode = normalizeCohortMode(options.mode);
  const fast = mode === "fast";
  const intervalMinutes = fast
    ? fastCohortIntervalMinutes(options.intervalMinutes ?? FAST_LANE_INTERVAL_MINUTES)
    : cohortIntervalMinutes(options.intervalMinutes);
  const lockKey = fast ? FAST_COHORT_LOCK_KEY : COHORT_LOCK_KEY;
  const empty = (skipped: CohortSkipReason): CohortRunResult => ({
    ran: false,
    skipped,
    mode,
    intervalMinutes,
    signals: 0,
    clusterEvents: 0,
    biasRows: 0,
    alerts: 0,
    at: new Date().toISOString(),
  });

  if (process.env.NODE_ENV === "test") return empty("test");
  if (process.env.RADAR_DEMO === "1") return empty("demo");
  if (intervalMinutes <= 0) return empty("disabled");

  const now = Date.now();
  // Fast lane 3 phút: khoá ngắn đúng bằng nhịp (sàn 1 phút) thay vì sàn 10
  // phút của cohort đầy đủ, và là khoá riêng nên hai làn chạy song song.
  const leaseMs = fast
    ? Math.max(1, intervalMinutes) * 60_000
    : cohortLeaseMs(intervalMinutes);
  const lock = await acquireCohortLock(now, leaseMs, lockKey);
  if (lock === null) return empty("error");
  if (!lock) return empty("locked");

  let snapshots;
  try {
    const query = { limit: 30, sort: "composite" as const, ...(fast ? { fast: true } : {}) };
    snapshots = await Promise.all([
      getRadarSnapshot({ side: "gainer", ...query }),
      getRadarSnapshot({ side: "loser", ...query }),
      getRadarSnapshot({ side: "unusual", ...query }),
    ]);
  } catch (error) {
    console.warn(
      "[RADAR-TRACK] Không lấy được snapshot chuẩn cho cohort:",
      error instanceof Error ? error.message : String(error)
    );
    await releaseCohortLock(lockKey);
    return empty("error");
  }

  const [gainer, loser, unusual] = snapshots;

  // Fast lane: chỉ alert URGENT, không ghi ledger/cluster/bias log — cohort
  // đầy đủ vẫn là nơi lưu dữ liệu đo và gửi ACTIONABLE/WATCH.
  if (fast) {
    const rowsBySymbol = new Map<string, RadarRow>();
    for (const snapshot of snapshots) {
      for (const row of snapshot.rows) {
        if (!rowsBySymbol.has(row.symbol)) rowsBySymbol.set(row.symbol, row);
      }
    }
    const alerts = await dispatchRadarAlerts([...rowsBySymbol.values()], gainer.market, {
      lane: "fast",
    }).catch(() => 0);
    return {
      ran: true,
      skipped: null,
      mode,
      intervalMinutes,
      signals: 0,
      clusterEvents: 0,
      biasRows: 0,
      alerts,
      at: new Date().toISOString(),
    };
  }

  // Đọc ledger một lần: vừa để dedupe, vừa để biết bias lần trước của mỗi
  // symbol+side — cơ sở của `prevBias`/`biasChanged` và alert trạng thái.
  const existing = await readSignals();

  // Cluster history + cảnh báo cấp cụm độc lập với việc có signal mới hay không.
  const clusterEvents = await recordClusterSnapshots(snapshots).catch(() => []);
  let clusterAlerts = 0;
  if (clusterEvents.length > 0) {
    clusterAlerts = await dispatchClusterAlerts(clusterEvents, gainer.market).catch(() => 0);
  }

  // RADAR-BIAS-LOG: ghi MỌI row của 3 snapshot (không chỉ cohort 12/side) kèm
  // feature đầu vào — dữ liệu thô cho backtest/ML. Không throw: lỗi bảng log
  // không được làm hỏng ledger/alert.
  const biasLog = await recordBiasSnapshot(
    [
      { side: "gainer", snapshot: gainer },
      { side: "loser", snapshot: loser },
      { side: "unusual", snapshot: unusual },
    ],
    new Date(now)
  );

  const plan = planCohorts({ gainer: gainer.rows, loser: loser.rows, unusual: unusual.rows });
  const btcPrice = gainer.market.btcPrice;
  // Cả 3 snapshot dùng cùng filter mặc định, nhưng ghi bucket hiệu lực của
  // snapshot thay vì env thô: env lẻ/bị kẹp sẽ được làm tròn đúng bucket mà
  // rows thực sự đã lọc, để track-record không so lệch filter về sau.
  const minVolume = gainer.minVolume;

  // RADAR-06-LEDGER: chụp nhãn catalyst + clusterId tại đúng thời điểm ghi.
  // Một lần đọc DB cho cả cohort; không có dữ liệu catalyst thì để trống nhãn
  // thay vì ghi false sai. Nhãn chỉ để phân tích, không vào score/bias.
  const catalystFacts = await loadCatalystFacts(now);
  const labelsBySymbol = new Map<string, CatalystLedgerLabels | null>();
  for (const { row } of plan) {
    if (labelsBySymbol.has(row.symbol)) continue;
    labelsBySymbol.set(
      row.symbol,
      catalystFacts ? catalystLabelsFor(row.symbol, catalystFacts, now) : null
    );
  }

  const prevBiasByKey = lastBiasBySymbolSide(existing);

  const candidates = plan.map<RadarSignalRecord>(({ side, row }) => {
    const setup = setupFor(row);
    const labels = labelsBySymbol.get(row.symbol) ?? null;
    const prevBias = prevBiasByKey.get(biasTrackKey(row.symbol, side)) ?? null;
    return {
      symbol: row.symbol,
      side,
      bias: row.bias,
      prevBias,
      biasChanged: prevBias !== null && prevBias !== row.bias,
      invalidationPrice: row.invalidationPrice ?? null,
      invalidationNote: row.invalidationNote ?? null,
      score: row.score,
      entryQuality: row.entryQuality,
      price: row.price,
      at: new Date(now).toISOString(),
      minVolume,
      regime: gainer.market.regime,
      setupPreset: "swing4h",
      btcPrice: btcPrice !== null && Number.isFinite(btcPrice) && btcPrice > 0 ? btcPrice : null,
      setup: setup
        ? {
            direction: setup.direction,
            entryLow: setup.entryLow,
            entryHigh: setup.entryHigh,
            tp1: setup.tp1,
            tp2: setup.tp2,
            stopLoss: setup.stopLoss,
          }
        : null,
      clusterId: row.clusterId ?? null,
      clusterLabel: row.clusterLabel ?? null,
      clusterSize: row.clusterSize ?? 1,
      clusterLeader: row.clusterLeader ?? false,
      clusterLaggard: row.clusterLaggard ?? false,
      // Không đuổi giá: move đã ≥2.5 ATR từ điểm nổ thì không còn là entry mới.
      actionable:
        row.bias !== "neutral" &&
        row.score >= 55 &&
        row.entryQuality >= 40 &&
        row.chaseRisk !== true,
      ...(labels
        ? {
            hasCatalyst: labels.hasCatalyst,
            catalystTypes: labels.catalystTypes,
            catalystSources: labels.catalystSources,
          }
        : {}),
    };
  });
  let signals = 0;
  let rowAlerts = 0;

  // Cảnh báo trạng thái cho watchlist: nhãn bị vô hiệu, hoặc giá đã vào / bỏ lỡ
  // vùng entry của tín hiệu cũ. Một lượt gửi cho cả hai loại.
  const latestByKey = latestSignalsByKey(existing);
  const stateInputs: StateAlertInput[] = [];
  for (const { side, row } of plan) {
    const prev = latestByKey.get(biasTrackKey(row.symbol, side));
    if (!prev) continue;
    stateInputs.push({
      symbol: row.symbol,
      side,
      bias: prev.bias,
      price: row.price,
      invalidationPrice: prev.invalidationPrice ?? null,
      invalidationNote: prev.invalidationNote ?? null,
      setup: prev.setup ?? null,
      prevAt: prev.at,
    });
  }
  const stateAlerts = await dispatchStateAlerts(stateInputs, gainer.market).catch(() => 0);

  if (candidates.length > 0) {
    try {
      // Ledger: chỉ ghi khi bias đổi so với lần chấm trước (hoặc lần đầu thấy),
      // không khoá theo ngày nên lật đi lật lại trong ngày vẫn đủ dòng. Alert:
      // chạy MỖI lượt cohort — dedupe/cooldown chống trùng (RADAR-TG/W1).
      // Alert → biasLogId: một symbol có thể xuất hiện ở cả gainer/loser; lấy
      // row log đầu tiên của symbol làm mốc đo (đủ để join outcome 1h/4h/24h).
      const biasLogIds = new Map<string, number>();
      for (const [key, id] of biasLog.idsBySymbolSide) {
        const symbol = key.slice(0, Math.max(0, key.indexOf("|")));
        if (symbol && !biasLogIds.has(symbol)) biasLogIds.set(symbol, id);
      }

      const outcome = await recordSignalBatch({
        candidates,
        existing,
        now,
        rows: plan.map((entry) => entry.row),
        market: gainer.market,
        biasLogIds,
      });
      signals = outcome.signals;
      rowAlerts = outcome.rowAlerts;
    } catch (error) {
      console.warn(
        "[RADAR-TRACK] Không ghi được signals:",
        error instanceof Error ? error.message : String(error)
      );
      await releaseCohortLock(lockKey);
      return empty("error");
    }
  }

  return {
    ran: true,
    skipped: null,
    mode,
    intervalMinutes,
    signals,
    clusterEvents: clusterEvents.length,
    biasRows: biasLog.inserted,
    alerts: clusterAlerts + rowAlerts + stateAlerts,
    at: new Date().toISOString(),
  };
}
