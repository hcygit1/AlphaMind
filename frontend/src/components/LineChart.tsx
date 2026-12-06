// 零依赖交互式 SVG 图表（折线图 / 面积图 / 正负柱状图）：
// 支持 Hover 十字准星、动态 Tooltip、图例显隐切换、参考线与坐标刻度。

import { useId, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export type ChartSeries = {
  name: string;
  color: string;
  values: number[];
  area?: boolean;
  dashed?: boolean;
};

const VIEW_W = 820;
const PAD_L = 62;
const PAD_R = 18;
const PAD_T = 16;
const PAD_B = 30;

function niceTicks(min: number, max: number, count = 5): number[] {
  if (Math.abs(max - min) < 1e-12) {
    return [min];
  }
  const step = (max - min) / (count - 1);
  return Array.from({ length: count }, (_, i) => min + i * step);
}

function pickXTickIndexes(n: number): number[] {
  if (n <= 10) return Array.from({ length: n }, (_, i) => i);
  const step = Math.floor((n - 1) / 4);
  const set = new Set<number>([0, step, step * 2, step * 3, n - 1]);
  return Array.from(set).sort((a, b) => a - b);
}

export function LineChart({
  series,
  labels,
  refLine,
  minFloor,
  maxCeiling,
  yFormat = (v) => v.toFixed(2),
  tooltipFormat,
  height = 260,
  showLegend
}: {
  series: ChartSeries[];
  labels: string[];
  /** 参考线（如 IC 的 0、净值的 1、初始资金），会强制纳入值域 */
  refLine?: number;
  /** 值域硬下限（例如净值曲线强制 >= 0，避免大跨度留白把下界推成负数） */
  minFloor?: number;
  /** 值域硬上限（例如回撤图强制 <= 0，避免出现正百分比刻度） */
  maxCeiling?: number;
  yFormat?: (v: number) => string;
  tooltipFormat?: (v: number) => string;
  height?: number;
  showLegend?: boolean;
}) {
  const gradPrefix = useId().replace(/:/g, "");
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visibleSeries = series.filter((s) => !hidden.has(s.name));
  const activeSeries = visibleSeries.length > 0 ? visibleSeries : series;

  const valid = activeSeries.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  if (!valid.length || !labels.length) {
    return <p className="chart-empty">暂无数据</p>;
  }

  const viewH = Math.max(180, height);
  const plotW = VIEW_W - PAD_L - PAD_R;
  const plotH = viewH - PAD_T - PAD_B;

  let min = Math.min(...valid);
  let max = Math.max(...valid);
  if (refLine !== undefined) {
    min = Math.min(min, refLine);
    max = Math.max(max, refLine);
  }
  const rawMin = Math.min(...valid);
  const span = Math.max(max - min, Math.abs(max) * 0.004, 1e-6);
  min -= span * 0.08;
  max += span * 0.08;
  if (minFloor !== undefined && rawMin >= minFloor && min < minFloor) {
    min = minFloor;
  }
  if (maxCeiling !== undefined && max > maxCeiling) {
    max = maxCeiling;
    if (min >= max) {
      min = max - 0.05;
    }
  }

  const n = labels.length;
  const x = (i: number) => (n === 1 ? PAD_L + plotW / 2 : PAD_L + (i * plotW) / (n - 1));
  const y = (v: number) => PAD_T + ((max - v) * plotH) / (max - min);

  const yTicks = niceTicks(min, max, 5);
  const xTickIdx = pickXTickIndexes(n);
  const formatTip = tooltipFormat ?? yFormat;

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    if (svgX < PAD_L - 12 || svgX > VIEW_W - PAD_R + 12) {
      setHoverIdx(null);
      return;
    }
    if (n === 1) {
      setHoverIdx(0);
      return;
    }
    const raw = ((svgX - PAD_L) / plotW) * (n - 1);
    const clamped = Math.max(0, Math.min(n - 1, Math.round(raw)));
    setHoverIdx(clamped);
  }

  function toggleSeries(name: string) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else if (series.length - next.size > 1) {
        next.add(name);
      }
      return next;
    });
  }

  const shouldShowLegend = showLegend ?? series.length > 1;
  const tooltipLeftPct = hoverIdx !== null ? (x(hoverIdx) / VIEW_W) * 100 : 0;
  const flipTooltip = tooltipLeftPct > 68;

  return (
    <figure className="chart-box">
      <div className="chart-stage">
        <svg
          viewBox={`0 0 ${VIEW_W} ${viewH}`}
          role="img"
          aria-label="折线图"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoverIdx(null)}
        >
          <defs>
            {activeSeries.map(
              (s, idx) =>
                s.area && (
                  <linearGradient key={s.name} id={`${gradPrefix}-area-${idx}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity="0.2" />
                    <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
                  </linearGradient>
                )
            )}
          </defs>

          {yTicks.map((t, idx) => (
            <g key={idx}>
              <line x1={PAD_L} x2={VIEW_W - PAD_R} y1={y(t)} y2={y(t)} className="chart-grid" />
              <text x={PAD_L - 8} y={y(t) + 4} textAnchor="end" className="chart-tick">
                {yFormat(t)}
              </text>
            </g>
          ))}

          {refLine !== undefined && (
            <line
              x1={PAD_L}
              x2={VIEW_W - PAD_R}
              y1={y(refLine)}
              y2={y(refLine)}
              className="chart-refline"
            />
          )}

          {xTickIdx.map((i) => (
            <text
              key={i}
              x={x(i)}
              y={viewH - 8}
              textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}
              className="chart-tick"
            >
              {labels[i]}
            </text>
          ))}

          {activeSeries.map((s, idx) => {
            const pts = s.values
              .map((v, i) => (Number.isFinite(v) ? { x: x(i), y: y(v), v, i } : null))
              .filter((p): p is { x: number; y: number; v: number; i: number } => p !== null);
            if (!pts.length) return null;

            const polyPoints =
              pts.length === 1
                ? `${PAD_L},${pts[0].y} ${VIEW_W - PAD_R},${pts[0].y}`
                : pts.map((p) => `${p.x},${p.y}`).join(" ");
            const areaPath =
              s.area && pts.length > 0
                ? pts.length === 1
                  ? `M ${PAD_L},${PAD_T + plotH} L ${PAD_L},${pts[0].y} L ${VIEW_W - PAD_R},${pts[0].y} L ${VIEW_W - PAD_R},${PAD_T + plotH} Z`
                  : `M ${pts[0].x},${PAD_T + plotH} L ${pts.map((p) => `${p.x},${p.y}`).join(" L ")} L ${pts[pts.length - 1].x},${PAD_T + plotH} Z`
                : null;

            return (
              <g key={s.name}>
                {areaPath && <path d={areaPath} fill={`url(#${gradPrefix}-area-${idx})`} />}
                <polyline
                  className="chart-line"
                  fill="none"
                  stroke={s.color}
                  strokeDasharray={s.dashed ? "5 4" : undefined}
                  points={polyPoints}
                />
                {pts.length === 1 && (
                  <circle cx={pts[0].x} cy={pts[0].y} r={4} fill="#ffffff" stroke={s.color} strokeWidth={2} />
                )}
              </g>
            );
          })}

          {hoverIdx !== null && (
            <g className="chart-hover-layer">
              <line
                x1={x(hoverIdx)}
                x2={x(hoverIdx)}
                y1={PAD_T}
                y2={PAD_T + plotH}
                className="chart-crosshair"
              />
              {activeSeries.map((s) => {
                const v = s.values[hoverIdx];
                if (!Number.isFinite(v)) return null;
                return (
                  <circle
                    key={s.name}
                    cx={x(hoverIdx)}
                    cy={y(v)}
                    r={4.2}
                    fill="#ffffff"
                    stroke={s.color}
                    strokeWidth={2.2}
                  />
                );
              })}
            </g>
          )}
        </svg>

        {hoverIdx !== null && (
          <div
            className={`chart-tooltip ${flipTooltip ? "flip" : ""}`}
            style={{ left: `${tooltipLeftPct}%` }}
            role="status"
          >
            <div className="chart-tooltip-title">{labels[hoverIdx]}</div>
            <div className="chart-tooltip-rows">
              {activeSeries.map((s) => {
                const v = s.values[hoverIdx];
                return (
                  <div key={s.name} className="chart-tooltip-row">
                    <span>
                      <i style={{ background: s.color }} aria-hidden="true" />
                      {s.name}
                    </span>
                    <strong>{Number.isFinite(v) ? formatTip(v) : "—"}</strong>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {shouldShowLegend && (
        <figcaption className="chart-legend">
          {series.map((s) => {
            const isHidden = hidden.has(s.name);
            return (
              <button
                key={s.name}
                type="button"
                className={`chart-legend-btn ${isHidden ? "muted-item" : ""}`}
                onClick={() => toggleSeries(s.name)}
                aria-pressed={!isHidden}
              >
                <i style={{ background: s.color }} aria-hidden="true" />
                <span>{s.name}</span>
              </button>
            );
          })}
        </figcaption>
      )}
    </figure>
  );
}

export function BarChart({
  values,
  labels,
  refLine = 0,
  yFormat = (v) => v.toFixed(2),
  tooltipFormat,
  overlay,
  positiveColor = "#c23b3b",
  negativeColor = "#1e7f4f",
  seriesName = "数值",
  height = 240
}: {
  values: (number | null)[];
  labels: string[];
  refLine?: number;
  yFormat?: (v: number) => string;
  tooltipFormat?: (v: number) => string;
  overlay?: { name: string; color: string; values: (number | null)[] };
  positiveColor?: string;
  negativeColor?: string;
  seriesName?: string;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const valid = [
    ...values,
    ...(overlay?.values ?? [])
  ].filter((v): v is number => v !== null && Number.isFinite(v));

  if (!valid.length || !labels.length) {
    return <p className="chart-empty">暂无数据</p>;
  }

  const viewH = Math.max(180, height);
  const plotW = VIEW_W - PAD_L - PAD_R;
  const plotH = viewH - PAD_T - PAD_B;

  let min = Math.min(...valid, refLine);
  let max = Math.max(...valid, refLine);
  const span = Math.max(max - min, 0.01);
  min -= span * 0.1;
  max += span * 0.1;

  const n = labels.length;
  const slotW = plotW / Math.max(n, 1);
  const barW = Math.max(3, Math.min(36, slotW * 0.64));
  const xCenter = (i: number) => PAD_L + slotW * (i + 0.5);
  const y = (v: number) => PAD_T + ((max - v) * plotH) / (max - min);
  const baseY = y(refLine);

  const yTicks = niceTicks(min, max, 5);
  const xTickIdx = pickXTickIndexes(n);
  const formatTip = tooltipFormat ?? yFormat;

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    if (svgX < PAD_L || svgX > VIEW_W - PAD_R) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.max(0, Math.min(n - 1, Math.floor((svgX - PAD_L) / slotW)));
    setHoverIdx(idx);
  }

  const overlayPoints = overlay
    ? overlay.values
        .map((v, i) => (v !== null && Number.isFinite(v) ? `${xCenter(i)},${y(v)}` : ""))
        .filter(Boolean)
        .join(" ")
    : "";

  const tooltipLeftPct = hoverIdx !== null ? (xCenter(hoverIdx) / VIEW_W) * 100 : 0;
  const flipTooltip = tooltipLeftPct > 68;

  return (
    <figure className="chart-box">
      <div className="chart-stage">
        <svg
          viewBox={`0 0 ${VIEW_W} ${viewH}`}
          role="img"
          aria-label="柱状图"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoverIdx(null)}
        >
          {yTicks.map((t, idx) => (
            <g key={idx}>
              <line x1={PAD_L} x2={VIEW_W - PAD_R} y1={y(t)} y2={y(t)} className="chart-grid" />
              <text x={PAD_L - 8} y={y(t) + 4} textAnchor="end" className="chart-tick">
                {yFormat(t)}
              </text>
            </g>
          ))}

          <line x1={PAD_L} x2={VIEW_W - PAD_R} y1={baseY} y2={baseY} className="chart-refline" />

          {values.map((v, i) => {
            if (v === null || !Number.isFinite(v)) return null;
            const yVal = y(v);
            const rectY = Math.min(yVal, baseY);
            const rectH = Math.max(1.5, Math.abs(baseY - yVal));
            const isHover = hoverIdx === i;
            return (
              <rect
                key={i}
                x={xCenter(i) - barW / 2}
                y={rectY}
                width={barW}
                height={rectH}
                rx={2}
                fill={v >= refLine ? positiveColor : negativeColor}
                opacity={hoverIdx === null || isHover ? 0.88 : 0.42}
              />
            );
          })}

          {overlay && overlayPoints && (
            <polyline
              className="chart-line"
              fill="none"
              stroke={overlay.color}
              points={overlayPoints}
            />
          )}

          {xTickIdx.map((i) => (
            <text
              key={i}
              x={xCenter(i)}
              y={viewH - 8}
              textAnchor={n <= 10 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle"}
              className="chart-tick"
            >
              {labels[i]}
            </text>
          ))}

          {hoverIdx !== null && (
            <line
              x1={xCenter(hoverIdx)}
              x2={xCenter(hoverIdx)}
              y1={PAD_T}
              y2={PAD_T + plotH}
              className="chart-crosshair"
            />
          )}
        </svg>

        {hoverIdx !== null && (
          <div
            className={`chart-tooltip ${flipTooltip ? "flip" : ""}`}
            style={{ left: `${tooltipLeftPct}%` }}
            role="status"
          >
            <div className="chart-tooltip-title">{labels[hoverIdx]}</div>
            <div className="chart-tooltip-rows">
              <div className="chart-tooltip-row">
                <span>
                  <i
                    style={{
                      background:
                        (values[hoverIdx] ?? 0) >= refLine ? positiveColor : negativeColor
                    }}
                    aria-hidden="true"
                  />
                  {seriesName}
                </span>
                <strong>
                  {values[hoverIdx] !== null && Number.isFinite(values[hoverIdx]!)
                    ? formatTip(values[hoverIdx]!)
                    : "—"}
                </strong>
              </div>
              {overlay && (
                <div className="chart-tooltip-row">
                  <span>
                    <i style={{ background: overlay.color }} aria-hidden="true" />
                    {overlay.name}
                  </span>
                  <strong>
                    {overlay.values[hoverIdx] !== null && Number.isFinite(overlay.values[hoverIdx]!)
                      ? formatTip(overlay.values[hoverIdx]!)
                      : "—"}
                  </strong>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {overlay && (
        <figcaption className="chart-legend">
          <span className="chart-legend-static">
            <i style={{ background: positiveColor }} aria-hidden="true" />正值 /{" "}
            <i style={{ background: negativeColor }} aria-hidden="true" />负值（{seriesName}）
          </span>
          <span className="chart-legend-static">
            <i style={{ background: overlay.color }} aria-hidden="true" />
            {overlay.name}
          </span>
        </figcaption>
      )}
    </figure>
  );
}
