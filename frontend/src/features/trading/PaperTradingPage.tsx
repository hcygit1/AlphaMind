import { AlertTriangle, Loader2, PieChart, RefreshCw, WalletCards } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ackTradeAlert,
  executeTradeDecision,
  getTradingAccount,
  listEquitySnapshots,
  listTradeAlerts,
  listTradeDecisions,
  listTradeSettlements,
  peekCached,
  refreshTrading
} from "../../api/client";
import type {
  EquitySnapshot,
  ExecuteDecisionResponse,
  TradeAlert,
  TradeDecision,
  TradeSettlement,
  TradingAccountResponse
} from "../../api/types";
import { CountUp } from "../../components/CountUp";
import { LineChart } from "../../components/LineChart";
import { showToast } from "../../components/Toast";
import {
  DECISION_STATUS_LABEL,
  ORDER_STATUS_LABEL,
  money,
  outcomePillClass,
  pct,
  returnClass,
  statusPillClass
} from "../../lib/format";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";

function compactMoney(value: number) {
  if (Math.abs(value) >= 10000) {
    return `${(value / 10000).toFixed(1)}万`;
  }
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
}

export function PaperTradingPage() {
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
  const [alerts, setAlerts] = useState<TradeAlert[]>(
    () => peekCached<TradeAlert[]>("/api/trading/alerts") ?? []
  );
  const [loading, setLoading] = useState(() => !cachedAccount);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const aliveRef = useRef(true);

  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    []
  );

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const [account, decisionList, settlementList, equityList, alertList] = await Promise.all([
        getTradingAccount(),
        listTradeDecisions(),
        listTradeSettlements(),
        listEquitySnapshots(),
        listTradeAlerts()
      ]);
      setAccountData(account);
      setDecisions(decisionList);
      setSettlements(settlementList);
      setEquitySnapshots(equityList);
      setAlerts(alertList);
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

  async function handleExecute(decisionId: string) {
    setBusy(decisionId);
    setError("");
    try {
      const result = await executeTradeDecision(decisionId);
      if (result.status === "executing") {
        showToast("已提交执行：Judge 风控校验中，完成后自动更新…", "info");
        await pollDecisionTerminal(decisionId);
      } else {
        const msg = describeExecuteResult(result);
        showToast(msg, result.status === "executed" ? "success" : "info");
        await loadAll();
      }
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setBusy(null);
    }
  }

  /** 轮询决策状态直至离开 executing（上限约 60 秒），终态后刷新页面数据并提示结果。 */
  async function pollDecisionTerminal(decisionId: string, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && aliveRef.current) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      if (!aliveRef.current) return;
      try {
        const list = await listTradeDecisions();
        const current = list.find((d) => d.id === decisionId);
        if (current && current.status !== "executing") {
          setDecisions(list);
          await loadAll();
          showToast(
            describeDecisionOutcome(current),
            current.status === "executed" ? "success" : "info"
          );
          return;
        }
      } catch {
        // 单次轮询失败不中断，继续等下一轮
      }
    }
    if (aliveRef.current) {
      showToast("决策仍在后台执行中，稍后刷新页面查看结果。", "info");
    }
  }

  async function handleAckAlert(alertId: string) {
    setBusy(alertId);
    setError("");
    try {
      await ackTradeAlert(alertId);
      showToast("已确认持仓告警", "success");
      await loadAll();
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleRefresh() {
    setBusy("refresh");
    setError("");
    try {
      const result = await refreshTrading();
      const { filled, rejected, postponed, cancelled } = result.orders;
      const alertNote = result.alerts.length > 0 ? `，触发告警 ${result.alerts.length} 条` : "";
      showToast(
        `撮合刷新完成：成交 ${filled}、拒单 ${rejected}、顺延 ${postponed}、取消 ${cancelled}，最新净值 ${money(result.equity.total_equity)}${alertNote}`,
        "success"
      );
      await loadAll();
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <section className="trading-workspace paper-trading" aria-label="模拟交易加载中">
        <div className="paper-grid">
          <div className="skeleton-card paper-equity" style={{ height: 320 }} />
          <div className="skeleton-card paper-allocation" style={{ height: 320 }} />
          <div className="skeleton-card paper-decisions" style={{ height: 220 }} />
          <div className="skeleton-card paper-positions" style={{ height: 220 }} />
        </div>
      </section>
    );
  }

  const account = accountData?.account;
  const sortedEquity = [...equitySnapshots].sort((a, b) => a.date.localeCompare(b.date));
  const latestEquity = sortedEquity.length > 0 ? sortedEquity[sortedEquity.length - 1] : null;
  const previousEquity = sortedEquity.length > 1 ? sortedEquity[sortedEquity.length - 2] : null;
  const tickerByDecision = new Map(decisions.map((d) => [d.id, d.ticker]));
  const sortedSettlements = [...settlements].sort((a, b) => b.settle_date.localeCompare(a.settle_date));
  const pendingDecisions = decisions.filter((d) => d.status === "draft");
  const openAlerts = alerts.filter((a) => a.status === "open");

  const totalEquity = latestEquity?.total_equity ?? account?.cash ?? null;
  const marketValue = latestEquity?.market_value ?? null;
  const cash = account?.cash ?? latestEquity?.cash ?? null;
  const initialCash = account?.initial_cash ?? null;
  const cumulativeReturn =
    initialCash != null && totalEquity != null && initialCash !== 0
      ? (totalEquity - initialCash) / initialCash
      : null;
  const dailyChange = latestEquity && previousEquity ? latestEquity.total_equity - previousEquity.total_equity : null;
  const marketShare =
    totalEquity != null && totalEquity !== 0 && latestEquity ? latestEquity.market_value / totalEquity : null;
  const marketSharePct = Math.max(0, Math.min(100, (marketShare ?? 0) * 100));

  return (
    <section className="trading-workspace paper-trading" aria-label="模拟交易工作区">
      <div className="paper-topbar">
        <span className="muted">
          账户：{account?.name ?? "默认模拟账户"}
          {latestEquity ? ` · 最新快照 ${latestEquity.date}` : ""}
        </span>
        <button className="paper-btn" type="button" onClick={handleRefresh} disabled={busy !== null}>
          {busy === "refresh" ? (
            <Loader2 className="spin" size={15} aria-hidden="true" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )}
          刷新账户与撮合
        </button>
      </div>

      {error && <p className="paper-error">{error}</p>}

      {openAlerts.length > 0 && (
        <div className="paper-notice" role="alert">
          <div className="paper-notice-head">
            <div className="paper-notice-icon" aria-hidden="true">
              <AlertTriangle size={16} />
            </div>
            <strong>持仓风控告警（{openAlerts.length}）</strong>
          </div>
          <div className="paper-alert-list">
            {openAlerts.map((alert) => {
              const sName = resolveSymbolName(alert.ticker, symbolMap);
              return (
                <div className="paper-alert-row" key={alert.id}>
                  <p>
                    <span className="paper-alert-ticker">
                      {alert.ticker}
                      {sName ? ` ${sName}` : ""}
                    </span>{" "}
                    {alert.message.startsWith(alert.ticker)
                      ? alert.message.slice(alert.ticker.length).trimStart()
                      : alert.message}
                    <small>（{alert.kind === "stop_loss_hit" ? "止损预警" : "目标触达"}）</small>
                  </p>
                  <button
                    className="paper-btn ghost"
                    type="button"
                    onClick={() => handleAckAlert(alert.id)}
                    disabled={busy !== null}
                  >
                    {busy === alert.id && <Loader2 className="spin" size={14} aria-hidden="true" />}
                    已知悉
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="paper-grid">
        <section className="paper-card hero-card paper-equity" aria-label="账户净值">
          <div className="paper-equity-head">
            <div>
              <span className="paper-label">账户总净值（元）</span>
              <strong className="paper-total">
                {totalEquity != null ? <CountUp value={totalEquity} format={money} /> : "—"}
              </strong>
              <div className="paper-equity-meta">
                <span className={returnClass(cumulativeReturn)}>累计 {signedPct(cumulativeReturn)}</span>
                {dailyChange != null && (
                  <span className={returnClass(dailyChange)}>日变动 {signedMoney(dailyChange)}</span>
                )}
                {latestEquity && <span>截至 {latestEquity.date}</span>}
              </div>
            </div>
          </div>
          {sortedEquity.length > 0 ? (
            <div className="paper-chart-wrap">
              <LineChart
                labels={sortedEquity.map((item) => item.date.slice(5))}
                refLine={initialCash ?? undefined}
                yFormat={compactMoney}
                tooltipFormat={money}
                height={196}
                showLegend={false}
                series={[
                  {
                    name: "总净值",
                    color: "#147d6f",
                    values: sortedEquity.map((item) => item.total_equity),
                    area: true
                  }
                ]}
              />
            </div>
          ) : (
            <div className="paper-empty compact">
              <WalletCards size={20} aria-hidden="true" />
              <span>暂无净值快照。完成一次「刷新账户与撮合」后会自动记录。</span>
            </div>
          )}
          <div className="paper-metrics">
            <div>
              <span>可用现金</span>
              <strong>{cash != null ? <CountUp value={cash} format={money} /> : "—"}</strong>
            </div>
            <div>
              <span>持仓市值</span>
              <strong>{marketValue != null ? <CountUp value={marketValue} format={money} /> : "—"}</strong>
            </div>
            <div>
              <span>初始资金</span>
              <strong>{initialCash != null ? <CountUp value={initialCash} format={money} /> : "—"}</strong>
            </div>
          </div>
        </section>

        <section className="paper-card paper-allocation" aria-label="资金分布">
          <div className="paper-card-head">
            <h2>
              <PieChart size={16} aria-hidden="true" />
              资金分布
            </h2>
            <span className="paper-chip">{accountData?.positions.length ?? 0} 只持仓</span>
          </div>
          {totalEquity != null && totalEquity > 0 ? (
            <div className="paper-allocation-body">
              <div
                className="paper-donut"
                style={{
                  background: `conic-gradient(var(--accent) 0 ${marketSharePct}%, #d5e2db ${marketSharePct}% 100%)`
                }}
                aria-label={`当前仓位 ${marketShare != null ? pct(marketShare) : "0%"}`}
              >
                <div className="paper-donut-hole">
                  <strong>{marketShare != null ? `${(marketShare * 100).toFixed(0)}%` : "0%"}</strong>
                  <span>仓位</span>
                </div>
              </div>
              <div className="paper-legend">
                <div className="paper-legend-item">
                  <i className="paper-dot" aria-hidden="true" />
                  <div>
                    <span>持仓市值</span>
                    <strong>{marketValue != null ? money(marketValue) : "—"}</strong>
                  </div>
                </div>
                <div className="paper-legend-item">
                  <i className="paper-dot muted" aria-hidden="true" />
                  <div>
                    <span>可用现金</span>
                    <strong>{cash != null ? money(cash) : "—"}</strong>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="paper-empty compact">
              <span>暂无资金分布数据。</span>
            </div>
          )}
          <div className="paper-account-meta">
            <div>
              <span>当前仓位</span>
              <strong>{marketShare != null ? pct(marketShare) : "—"}</strong>
            </div>
            <div>
              <span>待执行决策</span>
              <strong>{pendingDecisions.length} 条</strong>
            </div>
          </div>
        </section>

        <section className="paper-card paper-decisions" aria-label="交易决策">
          <div className="paper-card-head">
            <h2>交易决策</h2>
            <span className="paper-chip accent">{pendingDecisions.length} 条待执行</span>
          </div>
          {decisions.length === 0 ? (
            <div className="paper-empty">
              <WalletCards size={20} aria-hidden="true" />
              <span>暂无决策。完成深度投研后，到投研报告页点击「执行交易决策」。</span>
            </div>
          ) : (
            <div className="paper-decision-list">
              {decisions.map((decision) => {
                const sName = resolveSymbolName(decision.ticker, symbolMap);
                return (
                  <article className="paper-decision" key={decision.id}>
                    <div>
                      <span className="ticker-inline">
                        <strong className="mono">{decision.ticker}</strong>
                        {sName && <em>{sName}</em>}
                      </span>
                      <small>
                        {decision.trade_date} · {decision.rating ?? "—"} / {decision.action ?? "—"}
                      </small>
                    </div>
                    <div>
                      <span>入场 → 目标</span>
                      <strong>
                        {decision.entry_price ?? "—"} → {decision.price_target ?? "—"}
                      </strong>
                    </div>
                    <div>
                      <span>结算窗口</span>
                      <strong>T+{decision.settlement_days} 交易日</strong>
                    </div>
                    <div className="paper-decision-action">
                      {decision.status === "draft" ? (
                        <button
                          className="paper-btn primary"
                          type="button"
                          onClick={() => handleExecute(decision.id)}
                          disabled={busy !== null}
                        >
                          {busy === decision.id && <Loader2 className="spin" size={14} aria-hidden="true" />}
                          执行决策
                        </button>
                      ) : (
                        <span className={statusPillClass(decision.status)}>
                          {DECISION_STATUS_LABEL[decision.status] ?? decision.status}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="paper-card paper-positions" aria-label="当前持仓">
          <div className="paper-card-head">
            <h2>当前持仓</h2>
            <span className="paper-chip">{accountData?.positions.length ?? 0} 只</span>
          </div>
          {(accountData?.positions.length ?? 0) === 0 ? (
            <div className="paper-empty compact">
              <span>暂无持仓。</span>
            </div>
          ) : (
            <div className="paper-table-wrap">
              <table className="paper-table">
                <thead>
                  <tr>
                    <th>标的</th>
                    <th className="num">数量</th>
                    <th className="num">可卖 T+1</th>
                    <th className="num">平均成本</th>
                    <th className="num">成本合计</th>
                  </tr>
                </thead>
                <tbody>
                  {accountData?.positions.map((position) => {
                    const sName = resolveSymbolName(position.ticker, symbolMap);
                    return (
                      <tr key={position.ticker}>
                        <td>
                          <span className="ticker-inline">
                            <strong className="mono">{position.ticker}</strong>
                            {sName && <em>{sName}</em>}
                          </span>
                        </td>
                        <td className="num">{position.quantity.toLocaleString("zh-CN")}</td>
                        <td className="num">{position.available.toLocaleString("zh-CN")}</td>
                        <td className="num">{money(position.avg_cost)}</td>
                        <td className="num">{money(position.cost_total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="paper-card paper-orders" aria-label="订单记录">
          <div className="paper-card-head">
            <h2>订单记录</h2>
            <span className="paper-chip">{accountData?.orders.length ?? 0} 笔</span>
          </div>
          {(accountData?.orders.length ?? 0) === 0 ? (
            <div className="paper-empty compact">
              <span>暂无订单。</span>
            </div>
          ) : (
            <div className="paper-table-wrap">
              <table className="paper-table">
                <thead>
                  <tr>
                    <th>执行日 / 标的</th>
                    <th>方向</th>
                    <th className="num">数量</th>
                    <th>状态</th>
                    <th className="num">成交价 / 费用</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {accountData?.orders.map((order) => {
                    const sName = resolveSymbolName(order.ticker, symbolMap);
                    return (
                      <tr key={order.id}>
                        <td>
                          <strong className="mono">{order.exec_date}</strong>
                          <small>
                            {order.ticker}
                            {sName ? ` · ${sName}` : ""}
                          </small>
                        </td>
                        <td>{order.side === "buy" ? "买入" : "卖出"}</td>
                        <td className="num">{order.quantity.toLocaleString("zh-CN")}</td>
                        <td>
                          <span className={statusPillClass(order.status)}>
                            {ORDER_STATUS_LABEL[order.status] ?? order.status}
                          </span>
                        </td>
                        <td className="num">
                          {order.fill_price != null ? money(order.fill_price) : "—"} /{" "}
                          {order.fee_amount != null ? money(order.fee_amount) : "—"}
                        </td>
                        <td>{order.reject_reason ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="paper-card paper-settlements" aria-label="结算复盘">
          <div className="paper-card-head">
            <h2>结算复盘</h2>
            <span className="paper-chip">{settlements.length} 条</span>
          </div>
          {settlements.length === 0 ? (
            <div className="paper-empty compact">
              <span>暂无结算。到期后点击「刷新账户与撮合」完成 T+N 结算。</span>
            </div>
          ) : (
            <div className="paper-table-wrap">
              <table className="paper-table">
                <thead>
                  <tr>
                    <th>结算日 / 标的</th>
                    <th className="num">决策收益</th>
                    <th className="num">基准</th>
                    <th className="num">结果</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedSettlements.map((settlement) => {
                    const code = tickerByDecision.get(settlement.decision_id) ?? settlement.decision_id;
                    const sName = resolveSymbolName(code, symbolMap);
                    return (
                      <tr key={settlement.id}>
                        <td>
                          <strong className="mono">{settlement.settle_date}</strong>
                          <small>
                            {code}
                            {sName ? ` · ${sName}` : ""}
                          </small>
                        </td>
                        <td className={`num ${returnClass(settlement.decision_return)}`}>
                          {pct(settlement.decision_return)}
                        </td>
                        <td className="num">
                          {pct(settlement.benchmark_return)}
                          {settlement.excess_return != null && (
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
      </div>
    </section>
  );
}

function signedMoney(value: number | null | undefined) {
  if (value === null || value === undefined) {
    return "—";
  }
  return `${value > 0 ? "+" : ""}${money(value)}`;
}

function signedPct(value: number | null | undefined) {
  if (value === null || value === undefined) {
    return "—";
  }
  return `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
}

/** 异步执行轮询到终态后，用决策状态给出结果说明。 */
function describeDecisionOutcome(decision: TradeDecision) {
  let rejectReason = "";
  if (decision.judge_json) {
    try {
      rejectReason = String(JSON.parse(decision.judge_json)?.reject_reason ?? "");
    } catch {
      rejectReason = "";
    }
  }
  switch (decision.status) {
    case "executed":
      return "执行完成：订单已生成，等待 T+1 撮合。";
    case "rejected":
      return `已拒绝：${rejectReason || "未通过下单前校验"}`;
    case "blocked":
      return "Judge 拦截：决策未通过风控校验。";
    case "skipped":
      return "已跳过：Hold 或方向未知，未下单。";
    case "failed":
      return "执行失败：后台执行出错，请稍后重试。";
    default:
      return `决策状态已更新为${DECISION_STATUS_LABEL[decision.status] ?? decision.status}。`;
  }
}

function describeExecuteResult(result: ExecuteDecisionResponse) {
  switch (result.status) {
    case "executed": {
      const order = result.order ?? result.orders?.[result.orders.length - 1];
      if (order) {
        return `已下单：${order.ticker} ${order.side === "buy" ? "买入" : "卖出"} ${order.quantity} 股，执行日 ${order.exec_date}（待撮合）。`;
      }
      return "决策已执行。";
    }
    case "skipped":
      return `已跳过：${result.reason ?? "无需下单"}`;
    case "blocked":
      return `Judge 拦截：${result.reason ?? "决策未通过风控校验"}`;
    default:
      return `未成交：${result.reason ?? "订单被拒绝"}`;
  }
}
