import { ArrowUpRight, FileSearch, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getReport, listReports, peekCached } from "../../api/client";
import type { ReportDetailResponse, ReportSummary } from "../../api/types";
import { hashQueryParam, navigateToRoute } from "../../App";
import { signalPillClass, stripMarkdown } from "../../lib/format";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";
import { ReportDetail } from "./ReportDetail";

const SIGNAL_FILTERS = ["all", "buy", "hold", "sell"] as const;
type SignalFilter = (typeof SIGNAL_FILTERS)[number];

const SIGNAL_FILTER_LABEL: Record<SignalFilter, string> = {
  all: "全部",
  buy: "Buy",
  hold: "Hold",
  sell: "Sell"
};

function matchesSignal(signal: string, filter: SignalFilter) {
  if (filter === "all") return true;
  const norm = signal.trim().toLowerCase();
  if (filter === "buy") return norm.includes("buy") || norm.includes("买");
  if (filter === "sell") return norm.includes("sell") || norm.includes("卖");
  return norm.includes("hold") || norm.includes("持有") || norm.includes("观望");
}

export function ReportsPage() {
  const symbolMap = useSymbolMap();
  const cachedList = peekCached<ReportSummary[]>("/api/reports");
  const [reports, setReports] = useState<ReportSummary[]>(() => cachedList ?? []);
  const [detail, setDetail] = useState<ReportDetailResponse | null>(null);
  const [selectedReportId, setSelectedReportId] = useState("");
  const [loadingList, setLoadingList] = useState(() => !cachedList);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [signalFilter, setSignalFilter] = useState<SignalFilter>("all");
  const openRequestRef = useRef(0);

  const openReport = useCallback(async (report: ReportSummary) => {
    const requestId = ++openRequestRef.current;
    setSelectedReportId(report.id);
    const cachedDetail = peekCached<ReportDetailResponse>(`/api/reports/${report.id}`);
    if (cachedDetail) {
      setDetail(cachedDetail);
      setLoadingDetail(false);
    } else {
      setLoadingDetail(true);
    }
    setError("");
    try {
      const loaded = await getReport(report.id);
      if (requestId !== openRequestRef.current) {
        return;
      }
      setDetail(loaded);
    } catch (exc) {
      if (requestId !== openRequestRef.current) {
        return;
      }
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      if (requestId === openRequestRef.current) {
        setLoadingDetail(false);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    async function loadReports() {
      setError("");
      try {
        const loaded = await listReports();
        if (!mounted) {
          return;
        }
        setReports(loaded);
        if (loaded.length > 0) {
          const requestedId = hashQueryParam("id");
          const target = (requestedId && loaded.find((r) => r.id === requestedId)) || loaded[0];
          void openReport(target);
        }
      } catch (exc) {
        if (mounted) {
          setError(exc instanceof Error ? exc.message : String(exc));
        }
      } finally {
        if (mounted) {
          setLoadingList(false);
        }
      }
    }

    void loadReports();
    return () => {
      mounted = false;
    };
  }, [openReport]);

  const filteredReports = useMemo(() => {
    const q = query.trim().toLowerCase();
    return reports.filter((r) => {
      if (!matchesSignal(r.signal, signalFilter)) {
        return false;
      }
      if (!q) return true;
      const sName = resolveSymbolName(r.ticker, symbolMap).toLowerCase();
      return (
        r.ticker.toLowerCase().includes(q) ||
        sName.includes(q) ||
        r.trade_date.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q)
      );
    });
  }, [reports, query, signalFilter, symbolMap]);

  return (
    <section className="reports-workspace" aria-label="投研报告工作区">
      <div className="panel reports-panel">
        <div className="panel-heading compact">
          <h2>历史报告</h2>
          <span className="paper-chip">{loadingList ? "加载中" : `${filteredReports.length} / ${reports.length} 份`}</span>
        </div>

        <div className="report-filters">
          <div className="field-with-icon compact-field">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="搜索代码、股票名称或摘要…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="筛选报告"
            />
          </div>
          <div className="filter-pills" role="group" aria-label="按信号筛选">
            {SIGNAL_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`filter-pill ${signalFilter === f ? "active" : ""}`}
                onClick={() => setSignalFilter(f)}
              >
                {SIGNAL_FILTER_LABEL[f]}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="list-error">{error}</p>}

        <div className="report-list" aria-label="报告列表">
          {loadingList && (
            <div className="skeleton-stack" style={{ padding: 4 }}>
              <div className="skeleton-card" style={{ height: 84 }} />
              <div className="skeleton-card" style={{ height: 84 }} />
              <div className="skeleton-card" style={{ height: 84 }} />
            </div>
          )}
          {!loadingList &&
            filteredReports.map((report) => {
              const sName = resolveSymbolName(report.ticker, symbolMap);
              return (
                <button
                  key={report.id}
                  className={report.id === selectedReportId ? "active" : ""}
                  onClick={() => void openReport(report)}
                  type="button"
                  disabled={loadingDetail && report.id === selectedReportId}
                >
                  <div className="report-item-head">
                    <span className="ticker-inline">
                      <strong className="mono">{report.ticker}</strong>
                      {sName && <em>{sName}</em>}
                    </span>
                    <span className={signalPillClass(report.signal)}>{report.signal}</span>
                  </div>
                  <span className="report-item-date">{report.trade_date}</span>
                  <small>{stripMarkdown(report.summary)}</small>
                </button>
              );
            })}
          {!loadingList && filteredReports.length === 0 && (
            <div className="paper-empty compact">
              <FileSearch size={20} aria-hidden="true" />
              <span>
                {reports.length === 0
                  ? "暂无报告，请先发起一次深度投研。"
                  : "没有符合筛选条件的报告。"}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="report-detail-shell" aria-live="polite">
        {loadingDetail && (
          <div className="skeleton-stack">
            <div className="skeleton-card" style={{ height: 180 }} />
            <div className="skeleton-card" style={{ height: 340 }} />
          </div>
        )}
        {!loadingDetail && detail && <ReportDetail key={detail.report.id} detail={detail} />}
        {!loadingDetail && !detail && !loadingList && reports.length > 0 && (
          <div className="panel report-loading">
            <FileSearch size={22} aria-hidden="true" />
            <span>请选择左侧一份报告查看详情。</span>
          </div>
        )}
        {!loadingDetail && !detail && !loadingList && reports.length === 0 && (
          <div className="panel report-loading">
            <FileSearch size={24} aria-hidden="true" />
            <strong>暂无投研报告</strong>
            <span className="muted">发起一次深度投研任务后，报告与可执行交易决策会自动归档到这里。</span>
            <button
              type="button"
              className="paper-btn primary"
              onClick={() => navigateToRoute("deep-research")}
            >
              前往启动深度投研
              <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
