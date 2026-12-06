import { ClipboardList } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getTradingAccount, listTradeDecisions, peekCached } from "../../api/client";
import type { TradeDecision, TradingAccountResponse, TradingOrder } from "../../api/types";
import { CountUp } from "../../components/CountUp";
import { ORDER_STATUS_LABEL, money, statusPillClass } from "../../lib/format";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";

const ORDER_FILTERS = ["all", "pending", "filled", "rejected", "cancelled"] as const;
type OrderFilter = (typeof ORDER_FILTERS)[number];

const FILTER_LABEL: Record<OrderFilter, string> = {
  all: "全部",
  pending: "待成交",
  filled: "已成交",
  rejected: "已拒绝",
  cancelled: "已取消"
};

export function OrdersPositionsPage() {
  const symbolMap = useSymbolMap();
  const cachedAccount = peekCached<TradingAccountResponse>("/api/trading/account");
  const [accountData, setAccountData] = useState<TradingAccountResponse | null>(() => cachedAccount ?? null);
  const [decisions, setDecisions] = useState<TradeDecision[]>(
    () => peekCached<TradeDecision[]>("/api/trading/decisions") ?? []
  );
  const [loading, setLoading] = useState(() => !cachedAccount);
  const [error, setError] = useState("");
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const [account, decisionList] = await Promise.all([getTradingAccount(), listTradeDecisions()]);
      setAccountData(account);
      setDecisions(decisionList);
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

  const positions = accountData?.positions ?? [];
  const orders = useMemo(() => {
    const list = [...(accountData?.orders ?? [])];
    list.sort((a, b) =>
      a.exec_date === b.exec_date ? b.created_at.localeCompare(a.created_at) : b.exec_date.localeCompare(a.exec_date)
    );
    return list;
  }, [accountData?.orders]);

  const planByTicker = useMemo(() => {
    const map = new Map<string, TradeDecision>();
    for (const decision of decisions) {
      if (
        (decision.status === "executed" || decision.status === "settled") &&
        (decision.stop_loss || decision.price_target)
      ) {
        map.set(decision.ticker, decision);
      }
    }
    return map;
  }, [decisions]);

  const filteredOrders = orderFilter === "all" ? orders : orders.filter((o) => o.status === orderFilter);

  if (loading) {
    return (
      <section className="trading-workspace" aria-label="订单与持仓加载中">
        <div className="skeleton-stack">
          <div className="skeleton-card" style={{ height: 112 }} />
          <div className="skeleton-card" style={{ height: 210 }} />
          <div className="skeleton-card" style={{ height: 240 }} />
        </div>
      </section>
    );
  }

  const totalPositionCost = positions.reduce((sum, p) => sum + p.cost_total, 0);
  const totalFee = orders.reduce((sum, o) => sum + (o.fee_amount ?? 0), 0);
  const filledCount = orders.filter((o) => o.status === "filled").length;
  const fillRate = orders.length > 0 ? filledCount / orders.length : null;

  return (
    <section className="trading-workspace" aria-label="订单与持仓工作区">
      {error && <p className="paper-error">{error}</p>}

      <div className="metric-grid metric-grid-4">
        <div className="metric-card primary-metric">
          <span>持仓成本合计</span>
          <strong>
            <CountUp value={totalPositionCost} format={money} />
          </strong>
        </div>
        <div className="metric-card">
          <span>持仓只数</span>
          <strong>{positions.length} 只</strong>
        </div>
        <div className="metric-card">
          <span>累计手续费</span>
          <strong>
            <CountUp value={totalFee} format={money} />
          </strong>
        </div>
        <div className="metric-card">
          <span>订单成交率</span>
          <strong>{fillRate === null ? "—" : `${(fillRate * 100).toFixed(0)}%（${filledCount}/${orders.length}）`}</strong>
        </div>
      </div>

      <section className="paper-card" aria-label="当前持仓">
        <div className="paper-card-head">
          <h2>当前持仓</h2>
          <span className="paper-chip">{positions.length} 只</span>
        </div>
        {positions.length === 0 ? (
          <div className="paper-empty compact">
            <ClipboardList size={20} aria-hidden="true" />
            <span>暂无持仓。在模拟交易页执行买入决策后，这里会展示持仓明细。</span>
          </div>
        ) : (
          <div className="paper-table-wrap">
            <table className="paper-table">
              <thead>
                <tr>
                  <th>标的</th>
                  <th className="num">数量</th>
                  <th className="num">可卖（T+1）</th>
                  <th className="num">平均成本</th>
                  <th className="num">成本合计</th>
                  <th className="num">占持仓成本</th>
                  <th className="num">风控参考（止损 → 目标）</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((position) => {
                  const plan = planByTicker.get(position.ticker);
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
                      <td className="num">
                        {totalPositionCost > 0 ? `${((position.cost_total / totalPositionCost) * 100).toFixed(1)}%` : "—"}
                      </td>
                      <td className="num muted">
                        {plan ? `${money(plan.stop_loss)} → ${money(plan.price_target)}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="paper-card" aria-label="订单历史">
        <div className="paper-card-head">
          <h2>订单历史</h2>
          <span className="paper-chip">{orders.length} 笔</span>
        </div>
        <div className="tab-row" role="tablist" aria-label="订单状态筛选">
          {ORDER_FILTERS.map((filter) => {
            const count = filter === "all" ? orders.length : orders.filter((o) => o.status === filter).length;
            return (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={orderFilter === filter}
                className={orderFilter === filter ? "active" : ""}
                onClick={() => setOrderFilter(filter)}
              >
                {FILTER_LABEL[filter]}（{count}）
              </button>
            );
          })}
        </div>
        {filteredOrders.length === 0 ? (
          <div className="paper-empty compact">
            {orders.length === 0 ? (
              <span>暂无订单。在模拟交易页执行决策后，订单会记录在这里。</span>
            ) : (
              <span>该状态下暂无订单。</span>
            )}
          </div>
        ) : (
          <div className="paper-table-wrap">
            <table className="paper-table">
              <thead>
                <tr>
                  <th>执行日</th>
                  <th>标的</th>
                  <th>方向</th>
                  <th className="num">委托数量</th>
                  <th className="num">成交价</th>
                  <th className="num">成交量</th>
                  <th className="num">手续费</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.map((order) => (
                  <OrderRow key={order.id} order={order} symbolName={resolveSymbolName(order.ticker, symbolMap)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}

function OrderRow({ order, symbolName }: { order: TradingOrder; symbolName: string }) {
  return (
    <tr>
      <td className="mono">{order.exec_date}</td>
      <td>
        <span className="ticker-inline">
          <strong className="mono">{order.ticker}</strong>
          {symbolName && <em>{symbolName}</em>}
        </span>
      </td>
      <td>{order.side === "buy" ? "买入" : "卖出"}</td>
      <td className="num">{order.quantity.toLocaleString("zh-CN")}</td>
      <td className="num">{order.fill_price != null ? money(order.fill_price) : "—"}</td>
      <td className="num">{order.fill_quantity != null ? order.fill_quantity.toLocaleString("zh-CN") : "—"}</td>
      <td className="num">{order.fee_amount != null ? money(order.fee_amount) : "—"}</td>
      <td>
        <span className={statusPillClass(order.status)} title={order.reject_reason ?? undefined}>
          {ORDER_STATUS_LABEL[order.status] ?? order.status}
        </span>
        {order.status === "rejected" && order.reject_reason && <small>{order.reject_reason}</small>}
      </td>
    </tr>
  );
}
