import { Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  getTradingAccount,
  listEquitySnapshots,
  listTradeDecisions,
  listTradeSettlements,
  peekCached
} from "../../api/client";
import type {
  EquitySnapshot,
  TradeDecision,
  TradeSettlement,
  TradingAccountResponse
} from "../../api/types";
import { CountUp } from "../../components/CountUp";
import { LineChart } from "../../components/LineChart";
import { showToast } from "../../components/Toast";
import { money, outcomePillClass, pct, returnClass } from "../../lib/format";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";

function compactMoney(value: number) {
  if (Math.abs(value) >= 10000) {
    return `${(value / 10000).toFixed(1)}万`;
  }
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
}

export function ReviewAnalyticsPage() {
  const symbolMap = useSymbolMap();
  const cachedAccount = peekCached<TradingAccountResponse>("/api/trading/account");
  const [accountData, setAccountData] = useState<TradingAccountResponse | null>(() => cachedAccount ?? null);
  const [decisions, setDecisions] = useState<TradeDecision[]>(
    () => peekCached<TradeDecision[]>("/api/trading/decisions") ?? []
  );
  const [settlements, setSettlements] = useState<TradeSettlement[]>(
    () => peekCached<TradeSettlement[]>("/api/trading/settlements") ?? []
  );
  const [equitySnapshots, setEquitySnapshots] = useState<EquitySnapshot[]>(
    () => peekCached<EquitySnapshot[]>("/api/trading/equity") ?? []
  );
  const [loading, setLoading] = useState(() => !cachedAccount);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const [account, decisionList, settlementList, equityList] = await Promise.all([
        getTradingAccount(),
        listTradeDecisions(),
        listTradeSettlements(),
        listEquitySnapshots()
      ]);
      setAccountData(account);
      setDecisions(decisionList);
      setSettlements(settlementList);
      setEquitySnapshots(equityList);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    loadAll().finally(() => {
      if (mounted) {
        setLoading(false);
      }
    });
    return () => {
      mounted = false;
    };
  }, [loadAll]);

  async function handleReload() {
    setRefreshing(true);
    try {
      await loadAll();
      showToast("复盘数据已刷新", "success");
    } finally {
      setRefreshing(false);
    }
  }

  if (loading) {
    return (
      <section className="trading-workspace" aria-label="交易复盘加载中">
        <div className="skeleton-stack">
          <div className="skeleton-card" style={{ height: 112 }} />
          <div className="skeleton-card" style={{ height: 270 }} />
          <div className="skeleton-card" style={{ height: 220 }} />
        </div>
      </section>
    );
  }

  const sortedSettlements = [...settlements].sort((a, b) => b.settle_date.localeCompare(a.settle_date));
  const settledCount = sortedSettlements.length;
  const wins = sortedSettlements.filter((s) => s.decision_return > 0).length;
  const winRate = settledCount > 0 ? wins / settledCount : null;
  const avgReturn =
    settledCount > 0
      ? sortedSettlements.reduce((sum, s) => sum + s.decision_return, 0) / settledCount
      : null;
  const excessSettlements = sortedSettlements.filter(
    (s) => s.excess_return !== null && s.excess_return !== undefined
  );
  const avgExcess =
    excessSettlements.length > 0
      ? excessSettlements.reduce((sum, s) => sum + (s.excess_return ?? 0), 0) / excessSettlements.length
      : null;

  const decisionById = new Map(decisions.map((d) => [d.id, d]));
  const sortedEquity = [...equitySnapshots].sort((a, b) => a.date.localeCompare(b.date));
  const latestEquity = sortedEquity.length > 0 ? sortedEquity[sortedEquity.length - 1] : null;
  const initialCash = accountData?.account.initial_cash ?? null;
  const totalReturn =
    latestEquity && initialCash && initialCash > 0 ? latestEquity.total_equity / initialCash - 1 : null;

  return (
    <section className="trading-workspace" aria-label="交易复盘工作区">
      <div className="paper-topbar">
        <span className="muted">基准：沪深 300{latestEquity ? ` · 最新快照 ${latestEquity.date}` : ""}</span>
        <button className="paper-btn" type="button" onClick={handleReload} disabled={refreshing}>
          {refreshing ? (
            <Loader2 className="spin" size={15} aria-hidden="true" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )}
          刷新数据
        </button>
      </div>

      {error && <p className="paper-error">{error}</p>}

      <div className="metric-grid metric-grid-4">
        <div className="metric-card primary-metric">
          <span>平均超额收益</span>
          <strong className={returnClass(avgExcess)}>
            {avgExcess === null ? "—" : <CountUp value={avgExcess} format={pct} />}
          </strong>
        </div>
        <div className="metric-card">
          <span>胜率（收益 &gt; 0）</span>
          <strong>{winRate === null ? "—" : <CountUp value={winRate} format={pct} />}</strong>
        </div>
        <div className="metric-card">
          <span>平均决策收益</span>
          <strong className={returnClass(avgReturn)}>
            {avgReturn === null ? "—" : <CountUp value={avgReturn} format={pct} />}
          </strong>
        </div>
        <div className="metric-card">
          <span>已结算决策</span>
          <strong>{settledCount} 笔</strong>
        </div>
      </div>

      <section className="paper-card hero-card" aria-label="账户权益曲线">
        <div className="paper-card-head">
          <h2>账户权益曲线</h2>
          <div className="equity-heading-meta">
            <span>
              最新净值 <strong>{latestEquity ? money(latestEquity.total_equity) : "—"}</strong>
            </span>
            <span>
              累计收益 <strong className={returnClass(totalReturn)}>{pct(totalReturn)}</strong>
            </span>
          </div>
        </div>
        {sortedEquity.length === 0 ? (
          <div className="paper-empty compact">
            <span>暂无净值快照。在模拟交易页点击「刷新账户与撮合」即可生成。</span>
          </div>
        ) : (
          <div className="paper-chart-wrap padded">
            <LineChart
              labels={sortedEquity.map((s) => s.date.slice(5))}
              refLine={initialCash ?? undefined}
              yFormat={compactMoney}
              tooltipFormat={money}
              height={240}
              showLegend={false}
              series={[
                {
                  name: "总净值",
                  color: "#147d6f",
                  values: sortedEquity.map((s) => s.total_equity),
                  area: true
                }
              ]}
            />
          </div>
        )}
      </section>

      <section className="paper-card" aria-label="结算明细">
        <div className="paper-card-head">
          <h2>结算明细</h2>
          <span className="paper-chip">{settledCount} 条</span>
        </div>
        {settledCount === 0 ? (
          <div className="paper-empty compact">
            <span>暂无结算记录。决策到期后，在模拟交易页点击「刷新账户与撮合」完成结算。</span>
          </div>
        ) : (
          <div className="paper-table-wrap">
            <table className="paper-table">
              <thead>
                <tr>
                  <th>决策日期</th>
                  <th>结算日</th>
                  <th>标的</th>
                  <th className="num">参考 → 结算价</th>
                  <th className="num">决策收益</th>
                  <th className="num">基准 / 超额</th>
                  <th className="num">结果</th>
                </tr>
              </thead>
              <tbody>
                {sortedSettlements.map((settlement) => {
                  const decision = decisionById.get(settlement.decision_id);
                  const code = decision?.ticker ?? settlement.decision_id;
                  const sName = resolveSymbolName(code, symbolMap);
                  return (
                    <tr key={settlement.id}>
                      <td className="mono">{decision?.trade_date ?? "—"}</td>
                      <td className="mono">{settlement.settle_date}</td>
                      <td>
                        <span className="ticker-inline">
                          <strong className="mono">{code}</strong>
                          {sName && <em>{sName}</em>}
                        </span>
                      </td>
                      <td className="num">
                        {money(settlement.ref_price)} → {money(settlement.settle_price)}
                      </td>
                      <td className={`num ${returnClass(settlement.decision_return)}`}>
                        {pct(settlement.decision_return)}
                      </td>
                      <td className="num">
                        {pct(settlement.benchmark_return)}
                        {settlement.excess_return !== null && settlement.excess_return !== undefined && (
                          <small className={returnClass(settlement.excess_return)}>
                            超额 {pct(settlement.excess_return)}
                          </small>
                        )}
                      </td>
                      <td className="num">
                        <span className={outcomePillClass(settlement.outcome)}>{settlement.outcome}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
