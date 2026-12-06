import { LineChart as LineChartIcon, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getStrategyRun,
  listStrategyRuns,
  listStrategyTemplates,
  runStrategyBacktest
} from "../../api/client";
import type {
  BacktestMetrics,
  BacktestPeriod,
  BacktestResponse,
  StrategyRunRecord,
  StrategyTemplate
} from "../../api/types";
import { LineChart } from "../../components/LineChart";
import { showToast } from "../../components/Toast";
import { pct, returnClass } from "../../lib/format";
import { formatTickerWithName, useSymbolMap } from "../../lib/symbols";

const NAV_COLORS = { strategy: "#147d6f", benchmark: "#8ca0b5", drawdown: "#c23b3b" };

type RunView = {
  id?: string;
  name: string;
  metrics: BacktestMetrics;
  navCurve: BacktestResponse["nav_curve"];
  periods: BacktestPeriod[];
};

function computeDrawdownSeries(nav: number[]): number[] {
  let peak = -Infinity;
  return nav.map((v) => {
    if (!Number.isFinite(v)) return Number.NaN;
    if (v > peak) peak = v;
    return peak > 0 ? v / peak - 1 : 0;
  });
}

export function StrategyLabPage() {
  const symbolMap = useSymbolMap();
  const [templates, setTemplates] = useState<StrategyTemplate[]>([]);
  const [templateKey, setTemplateKey] = useState("");
  const [name, setName] = useState("");
  const [rulesText, setRulesText] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<RunView | null>(null);
  const [runs, setRuns] = useState<StrategyRunRecord[]>([]);

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await listStrategyRuns());
    } catch {
      // 历史列表失败不阻塞主流程
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    listStrategyTemplates()
      .then((list) => {
        if (!mounted || !list.length) {
          return;
        }
        setTemplates(list);
        applyTemplate(list[0]);
      })
      .catch((exc) => mounted && setError(exc instanceof Error ? exc.message : String(exc)));
    void loadRuns();
    return () => {
      mounted = false;
    };
  }, [loadRuns]);

  function applyTemplate(t: StrategyTemplate) {
    setTemplateKey(t.key);
    setName(t.name);
    setRulesText(JSON.stringify(t.rules, null, 2));
  }

  async function run() {
    let rules: Record<string, unknown>;
    try {
      rules = JSON.parse(rulesText);
    } catch {
      setError("规则 JSON 格式有误，请检查后重试");
      return;
    }
    if (!name.trim()) {
      setError("请填写策略名称");
      return;
    }
    setRunning(true);
    setError("");
    try {
      const res = await runStrategyBacktest({
        name: name.trim(),
        rules,
        start: start || null,
        end: end || null
      });
      setView({
        id: res.run_id,
        name: res.name,
        metrics: res.metrics,
        navCurve: res.nav_curve,
        periods: res.periods
      });
      showToast(`策略「${res.name}」回测完成`, "success");
      void loadRuns();
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setRunning(false);
    }
  }

  async function openRun(id: string) {
    setError("");
    try {
      const runRecord = await getStrategyRun(id);
      if (runRecord.detail) {
        setView({
          id: runRecord.id,
          name: runRecord.name,
          metrics: {
            n_periods: runRecord.n_periods,
            annual_return: runRecord.annual_return,
            sharpe: runRecord.sharpe,
            max_drawdown: runRecord.max_drawdown,
            win_rate: runRecord.win_rate ?? null,
            avg_turnover: runRecord.avg_turnover ?? null,
            benchmark_annual_return: runRecord.benchmark_annual_return,
            n_limit_up_blocked: runRecord.detail.n_limit_up_blocked ?? null
          },
          navCurve: runRecord.detail.nav_curve,
          periods: runRecord.detail.periods
        });
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  const m = view?.metrics;
  const navLabels = useMemo(
    () => (view ? ["期初", ...view.navCurve.dates.map((d) => d.slice(0, 7))] : []),
    [view]
  );
  const drawdownSeries = useMemo(
    () => (view ? computeDrawdownSeries(view.navCurve.nav) : []),
    [view]
  );

  return (
    <section className="lab-workspace" aria-label="策略回测工作区">
      <div className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              <LineChartIcon size={17} aria-hidden="true" /> 策略回测配置
            </h2>
            <p>选择内置策略模板或直接编辑规则 JSON，运行费后历史回测。</p>
          </div>
        </div>
        <div className="panel-body">
          <div className="lab-form">
            <label>
              <span>模板</span>
              <select
                value={templateKey}
                onChange={(e) => {
                  const t = templates.find((x) => x.key === e.target.value);
                  if (t) applyTemplate(t);
                }}
              >
                {templates.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>策略名称</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              <span>起始日期</span>
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label>
              <span>截止日期</span>
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <button
              className="paper-btn primary lab-submit"
              type="button"
              onClick={() => void run()}
              disabled={running || !rulesText}
            >
              {running && <Loader2 className="spin" size={15} aria-hidden="true" />}
              {running ? "回测中…" : "开始回测"}
            </button>
          </div>
          <details className="lab-rules">
            <summary>规则 JSON（可展开自定义因子权重与筛选条件）</summary>
            <textarea
              value={rulesText}
              onChange={(e) => setRulesText(e.target.value)}
              rows={10}
              spellCheck={false}
            />
          </details>
          {error && <p className="form-error">{error}</p>}
        </div>
      </div>

      {view && m && (
        <>
          <div className="metric-grid">
            {[
              {
                label: "策略年化",
                value: m.annual_return != null ? pct(m.annual_return) : "—",
                cls: returnClass(m.annual_return),
                primary: true
              },
              {
                label: "基准年化",
                value: m.benchmark_annual_return != null ? pct(m.benchmark_annual_return) : "—"
              },
              { label: "夏普比率", value: m.sharpe?.toFixed(2) ?? "—" },
              { label: "最大回撤", value: m.max_drawdown != null ? pct(m.max_drawdown) : "—" },
              { label: "月度胜率", value: m.win_rate != null ? pct(m.win_rate) : "—" },
              { label: "月均换手", value: m.avg_turnover != null ? pct(m.avg_turnover) : "—" },
              {
                label: "涨停拦截",
                value: m.n_limit_up_blocked != null ? `${m.n_limit_up_blocked} 次` : "—"
              }
            ].map((x) => (
              <div key={x.label} className={`metric-card ${x.primary ? "primary-metric" : ""}`.trim()}>
                <span>{x.label}</span>
                <strong className={x.cls}>{x.value}</strong>
              </div>
            ))}
          </div>

          <div className="panel hero-card">
            <div className="panel-heading">
              <div>
                <h2>{view.name} · 净值曲线</h2>
                <p>费后净值 vs 全池等权基准（零成本口径）；点击底部图例可单独观察。</p>
              </div>
            </div>
            <div className="panel-body">
              <LineChart
                labels={navLabels}
                refLine={1}
                minFloor={0}
                tooltipFormat={(v) => v.toFixed(3)}
                series={[
                  { name: "策略净值", color: NAV_COLORS.strategy, values: view.navCurve.nav, area: true },
                  {
                    name: "基准净值",
                    color: NAV_COLORS.benchmark,
                    values: view.navCurve.benchmark_nav,
                    dashed: true
                  }
                ]}
              />
            </div>

            <div className="panel-subdivider">
              <strong>动态回撤曲线（Underwater）</strong>
            </div>
            <div className="panel-body">
              <LineChart
                labels={navLabels}
                refLine={0}
                maxCeiling={0}
                yFormat={(v) => `${(v * 100).toFixed(0)}%`}
                tooltipFormat={(v) => pct(v)}
                height={180}
                showLegend={false}
                series={[
                  {
                    name: "策略回撤",
                    color: NAV_COLORS.drawdown,
                    values: drawdownSeries,
                    area: true
                  }
                ]}
              />
            </div>
          </div>

          <div className="panel">
            <div className="panel-heading compact">
              <h2>逐期调仓明细</h2>
              <span className="paper-chip">{m.n_periods} 期</span>
            </div>
            <div className="table-scroll">
              <table className="paper-table sticky-head">
                <thead>
                  <tr>
                    <th>调仓日</th>
                    <th>持仓（{view.periods[0]?.holdings.length ?? 0} 只）</th>
                    <th className="num">费后收益</th>
                    <th className="num">换手率</th>
                    <th className="num">交易成本</th>
                  </tr>
                </thead>
                <tbody>
                  {view.periods.map((p) => (
                    <tr key={p.date}>
                      <td className="mono">{p.date}</td>
                      <td className="holdings">
                        {p.holdings.length
                          ? p.holdings.map((h) => (
                              <span key={h} className="holding-chip">
                                {formatTickerWithName(h, symbolMap)}
                              </span>
                            ))
                          : "空仓"}
                      </td>
                      <td className={`num ${returnClass(p.ret)}`}>{pct(p.ret)}</td>
                      <td className="num">{pct(p.turnover)}</td>
                      <td className="num">{pct(p.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="panel">
        <div className="panel-heading compact">
          <h2>历史回测记录</h2>
          <span className="paper-chip">{runs.length} 条 · 点击行加载详情</span>
        </div>
        {runs.length ? (
          <div className="table-scroll">
            <table className="paper-table sticky-head">
              <thead>
                <tr>
                  <th>名称</th>
                  <th>区间</th>
                  <th className="num">期数</th>
                  <th className="num">年化</th>
                  <th className="num">基准</th>
                  <th className="num">夏普</th>
                  <th className="num">最大回撤</th>
                  <th className="num">时间</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr
                    key={r.id}
                    className={`clickable-row ${view?.id === r.id ? "active-row" : ""}`}
                    onClick={() => void openRun(r.id)}
                  >
                    <td>
                      <strong>{r.name}</strong>
                    </td>
                    <td className="mono">
                      {r.start_date} ~ {r.end_date}
                    </td>
                    <td className="num">{r.n_periods}</td>
                    <td className={`num ${returnClass(r.annual_return)}`}>
                      {r.annual_return != null ? pct(r.annual_return) : "—"}
                    </td>
                    <td className={`num ${returnClass(r.benchmark_annual_return)}`}>
                      {r.benchmark_annual_return != null ? pct(r.benchmark_annual_return) : "—"}
                    </td>
                    <td className="num">{r.sharpe?.toFixed(2) ?? "—"}</td>
                    <td className="num">{r.max_drawdown != null ? pct(r.max_drawdown) : "—"}</td>
                    <td className="num muted">{r.created_at.slice(0, 16)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="paper-empty compact">
            <span>暂无记录，先运行一次策略回测。</span>
          </div>
        )}
      </div>
    </section>
  );
}
