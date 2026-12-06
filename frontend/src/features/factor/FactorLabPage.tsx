import { FlaskConical, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { evaluateFactor, listFactorEvals, listFactors } from "../../api/client";
import type { FactorEvalRecord, FactorEvalResponse, FactorMeta } from "../../api/types";
import { BarChart, LineChart } from "../../components/LineChart";
import { showToast } from "../../components/Toast";
import { pct, returnClass } from "../../lib/format";

/** 历史记录「参数」列：{"window": 20} → window=20，解析失败时原样返回。 */
function formatParams(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>);
      if (entries.length > 0) {
        return entries.map(([key, value]) => `${key}=${String(value)}`).join(", ");
      }
    }
  } catch {
    // 非 JSON 字符串原样展示
  }
  return raw;
}

function rollingMean(values: (number | null)[], window = 6): (number | null)[] {
  return values.map((_, idx) => {
    const slice = values
      .slice(Math.max(0, idx - window + 1), idx + 1)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    if (!slice.length) return null;
    return slice.reduce((acc, v) => acc + v, 0) / slice.length;
  });
}

// Q1（因子值最低）→ Q5（最高）浅到深
const Q_COLORS = ["#94a8bd", "#6a90bc", "#3e74b5", "#1f5394", "#0d3a6b"];
const LS_COLOR = "#147d6f";

export function FactorLabPage() {
  const [factors, setFactors] = useState<FactorMeta[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [params, setParams] = useState<Record<string, number>>({});
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<FactorEvalResponse | null>(null);
  const [evals, setEvals] = useState<FactorEvalRecord[]>([]);

  const loadEvals = useCallback(async () => {
    try {
      setEvals(await listFactorEvals());
    } catch {
      // 历史列表失败不阻塞主流程
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    listFactors()
      .then((list) => {
        if (!mounted || !list.length) {
          return;
        }
        setFactors(list);
        setSelected(list[0].key);
        setParams({ ...list[0].default_params });
      })
      .catch((exc) => mounted && setError(exc instanceof Error ? exc.message : String(exc)));
    void loadEvals();
    return () => {
      mounted = false;
    };
  }, [loadEvals]);

  const current = factors.find((f) => f.key === selected);

  function pickFactor(key: string) {
    setSelected(key);
    const meta = factors.find((f) => f.key === key);
    setParams(meta ? { ...meta.default_params } : {});
  }

  async function run() {
    if (!selected) {
      return;
    }
    setRunning(true);
    setError("");
    try {
      const res = await evaluateFactor({
        factor: selected,
        params: Object.keys(params).length ? params : null,
        start: start || null,
        end: end || null
      });
      setResult(res);
      if (res.summary.n_periods === 0) {
        showToast("有效评价期数为 0：横截面至少需要 20 只成分股日线数据", "info");
      } else {
        showToast(`因子 ${selected} 评价完成（共 ${res.summary.n_periods} 期）`, "success");
      }
      void loadEvals();
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setRunning(false);
    }
  }

  const s = result?.summary;
  const icLabels = result?.ic_series.map((p) => p.date.slice(0, 7)) ?? [];
  const icValues = useMemo(() => result?.ic_series.map((p) => p.ic ?? null) ?? [], [result]);
  const icRoll6 = useMemo(() => rollingMean(icValues, 6), [icValues]);
  const navLabels = result?.quantile ? ["期初", ...result.quantile.dates.map((d) => d.slice(0, 7))] : [];

  return (
    <section className="lab-workspace" aria-label="因子实验室">
      <div className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              <FlaskConical size={17} aria-hidden="true" /> 因子评价参数
            </h2>
            <p>选择价量因子与回测区间，输出月度秩相关 IC、分层净值与多空检验结果。</p>
          </div>
        </div>
        <div className="panel-body">
          <div className="lab-form">
            <label>
              <span>因子</span>
              <select value={selected} onChange={(e) => pickFactor(e.target.value)}>
                {factors.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.key}
                  </option>
                ))}
              </select>
            </label>
            {Object.entries(params).map(([key, value]) => (
              <label key={key}>
                <span>{key}</span>
                <input
                  type="number"
                  min={2}
                  value={value}
                  onChange={(e) => setParams((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                />
              </label>
            ))}
            <label>
              <span>起始日期</span>
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label>
              <span>截止日期</span>
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <button className="paper-btn primary lab-submit" type="button" onClick={() => void run()} disabled={running || !selected}>
              {running && <Loader2 className="spin" size={15} aria-hidden="true" />}
              {running ? "计算中…" : "开始评价"}
            </button>
          </div>
          {current && <p className="lab-hint">{current.description}</p>}
          {error && <p className="form-error">{error}</p>}
        </div>
      </div>

      {result && s && s.n_periods === 0 && (
        <div className="panel">
          <div className="paper-empty compact">
            <strong>本次评价有效样本期数为 0</strong>
            <span>
              月度横截面检验每期至少需要 20 只有效成分股日线数据。请扩大起止日期区间，或前往「系统设置」页同步沪深 300 行情底座。
            </span>
          </div>
        </div>
      )}

      {result && s && s.n_periods > 0 && (
        <>
          <div className="metric-grid metric-grid-5">
            {[
              { label: "样本期数", value: `${s.n_periods} 期` },
              { label: "IC 均值", value: s.ic_mean?.toFixed(4) ?? "—", cls: returnClass(s.ic_mean) },
              { label: "ICIR", value: s.icir?.toFixed(3) ?? "—", cls: returnClass(s.icir) },
              { label: "IC 胜率", value: s.win_rate != null ? pct(s.win_rate) : "—" },
              {
                label: "多空年化",
                value: s.long_short_annual != null ? pct(s.long_short_annual) : "—",
                cls: returnClass(s.long_short_annual),
                primary: true
              }
            ].map((m) => (
              <div key={m.label} className={`metric-card ${m.primary ? "primary-metric" : ""}`.trim()}>
                <span>{m.label}</span>
                <strong className={m.cls}>{m.value}</strong>
              </div>
            ))}
          </div>

          <div className="panel hero-card">
            <div className="panel-heading">
              <div>
                <h2>月度 IC 分布与 6 期滚动均值</h2>
                <p>因子值与下期收益的秩相关系数（正红负绿），持续同号说明预测稳定。</p>
              </div>
            </div>
            <div className="panel-body">
              <BarChart
                labels={icLabels}
                values={icValues}
                refLine={0}
                seriesName="月度 IC"
                yFormat={(v) => v.toFixed(2)}
                tooltipFormat={(v) => v.toFixed(4)}
                overlay={{ name: "6 期滚动均值", color: "#0d3a6b", values: icRoll6 }}
              />
            </div>
          </div>

          {result.quantile && result.long_short_nav && (
            <div className="panel">
              <div className="panel-heading">
                <div>
                  <h2>分层净值与多空组合</h2>
                  <p>Q1 为因子值最低 20%，Q5 为最高 20%；点击底部图例可开关单条曲线。</p>
                </div>
              </div>
              <div className="panel-body">
                <LineChart
                  labels={navLabels}
                  refLine={1}
                  minFloor={0}
                  tooltipFormat={(v) => v.toFixed(3)}
                  series={[
                    ...Object.entries(result.quantile.navs).map(([name, values], i) => ({
                      name,
                      color: Q_COLORS[i % Q_COLORS.length],
                      values
                    })),
                    { name: "多空 (Q5−Q1)", color: LS_COLOR, values: result.long_short_nav ?? [] }
                  ]}
                />
              </div>

              {s.quantile_annuals && (
                <>
                  <div className="panel-subdivider">
                    <strong>分组年化收益单调性</strong>
                  </div>
                  <div className="panel-body">
                    <BarChart
                      labels={[...Object.keys(s.quantile_annuals), "多空"]}
                      values={[...Object.values(s.quantile_annuals), s.long_short_annual ?? null]}
                      refLine={0}
                      seriesName="年化收益"
                      yFormat={(v) => `${(v * 100).toFixed(0)}%`}
                      tooltipFormat={(v) => pct(v)}
                      height={190}
                    />
                  </div>
                  <div className="paper-table-wrap">
                    <table className="paper-table">
                      <thead>
                        <tr>
                          <th>分组</th>
                          {Object.keys(s.quantile_annuals).map((q) => (
                            <th key={q} className="num">
                              {q}
                            </th>
                          ))}
                          <th className="num">多空</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>
                            <strong>年化收益</strong>
                          </td>
                          {Object.values(s.quantile_annuals).map((v, i) => (
                            <td key={i} className={`num ${returnClass(v)}`}>
                              {v != null ? pct(v) : "—"}
                            </td>
                          ))}
                          <td className={`num ${returnClass(s.long_short_annual)}`}>
                            <strong>{s.long_short_annual != null ? pct(s.long_short_annual) : "—"}</strong>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}

      <div className="panel">
        <div className="panel-heading compact">
          <h2>历史评价记录</h2>
          <span className="paper-chip">{evals.length} 条</span>
        </div>
        {evals.length ? (
          <div className="table-scroll">
            <table className="paper-table sticky-head">
              <thead>
                <tr>
                  <th>因子</th>
                  <th>参数</th>
                  <th>区间</th>
                  <th className="num">IC 均值</th>
                  <th className="num">ICIR</th>
                  <th className="num">IC 胜率</th>
                  <th className="num">多空年化</th>
                  <th className="num">时间</th>
                </tr>
              </thead>
              <tbody>
                {evals.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <strong>{e.factor_key}</strong>
                    </td>
                    <td className="mono">{formatParams(e.params)}</td>
                    <td className="mono">
                      {e.start_date} ~ {e.end_date}
                    </td>
                    <td className={`num ${returnClass(e.ic_mean)}`}>{e.ic_mean?.toFixed(4) ?? "—"}</td>
                    <td className={`num ${returnClass(e.icir)}`}>{e.icir?.toFixed(3) ?? "—"}</td>
                    <td className="num">{e.win_rate != null ? pct(e.win_rate) : "—"}</td>
                    <td className={`num ${returnClass(e.long_short_annual)}`}>
                      {e.long_short_annual != null ? pct(e.long_short_annual) : "—"}
                    </td>
                    <td className="num muted">{e.created_at.slice(0, 16)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="paper-empty compact">
            <span>暂无记录，配置上方因子参数并运行一次评价。</span>
          </div>
        )}
      </div>
    </section>
  );
}
