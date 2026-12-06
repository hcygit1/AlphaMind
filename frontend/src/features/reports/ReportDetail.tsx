import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AGENT_CONTEXT_SYNC_EVENT,
  AGENT_SESSION_READY_EVENT,
  currentAgentSessionId,
  executeTradeDecision,
  listTradeDecisions,
  savePageContext,
  type AgentContextSyncDetail
} from "../../api/client";
import type { ReportDetailResponse, TradeDecision } from "../../api/types";
import { showToast } from "../../components/Toast";
import { DECISION_STATUS_LABEL, signalPillClass, statusPillClass, stripMarkdown } from "../../lib/format";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";

export function ReportDetail({ detail }: { detail: ReportDetailResponse }) {
  const symbolMap = useSymbolMap();
  const symbolName = resolveSymbolName(detail.report.ticker, symbolMap);
  const [activeTab, setActiveTab] = useState(detail.sections[0]?.id ?? "");
  const active = detail.sections.find((section) => section.id === activeTab) ?? detail.sections[0];
  const finalDecision = detail.sections.find((section) => section.id === "final_decision");

  const [decision, setDecision] = useState<TradeDecision | null>(null);
  const [executing, setExecuting] = useState(false);
  const [executeMessage, setExecuteMessage] = useState("");
  const [executeError, setExecuteError] = useState("");
  const aliveRef = useRef(true);

  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    []
  );

  useEffect(() => {
    let mounted = true;
    setDecision(null);
    setExecuteMessage("");
    setExecuteError("");
    listTradeDecisions()
      .then((decisions) => {
        if (mounted) {
          setDecision(decisions.find((d) => d.report_id === detail.report.id) ?? null);
        }
      })
      .catch(() => {
        // 决策加载失败不阻塞报告阅读
      });
    return () => {
      mounted = false;
    };
  }, [detail.report.id]);

  async function pollDecisionTerminal(decisionId: string, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && aliveRef.current) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      if (!aliveRef.current) return;
      try {
        const list = await listTradeDecisions();
        const current = list.find((d) => d.id === decisionId);
        if (current && current.status !== "executing") {
          setDecision(current);
          const msg = `决策状态已更新：${DECISION_STATUS_LABEL[current.status] ?? current.status}。`;
          setExecuteMessage(msg);
          showToast(msg, current.status === "executed" ? "success" : "info");
          return;
        }
      } catch {
        // 单次轮询失败不中断
      }
    }
    if (aliveRef.current) {
      setExecuteMessage("决策仍在后台执行中，稍后可在模拟交易页查看结果。");
    }
  }

  async function handleExecute() {
    if (!decision) {
      return;
    }
    setExecuting(true);
    setExecuteMessage("");
    setExecuteError("");
    try {
      const result = await executeTradeDecision(decision.id);
      if (result.status === "executing") {
        setExecuteMessage("决策已提交后台执行（Judge 评审中），完成后自动更新…");
        showToast("已提交后台执行，正在风控评审…", "info");
        await pollDecisionTerminal(decision.id);
      } else if (result.status === "executed") {
        const order = result.order ?? result.orders?.[result.orders.length - 1];
        const msg = order
          ? `已下单：${order.ticker} ${order.side === "buy" ? "买入" : "卖出"} ${order.quantity} 股，执行日 ${order.exec_date}。`
          : "决策已执行。";
        setExecuteMessage(msg);
        showToast(msg, "success");
        const decisions = await listTradeDecisions();
        setDecision(decisions.find((d) => d.id === decision.id) ?? decision);
      } else {
        const msg = `${result.status === "blocked" ? "Judge 拦截" : "未下单"}：${result.reason ?? ""}`;
        setExecuteMessage(msg);
        showToast(msg, "info");
        const decisions = await listTradeDecisions();
        setDecision(decisions.find((d) => d.id === decision.id) ?? decision);
      }
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setExecuteError(msg);
      showToast(msg, "error");
    } finally {
      setExecuting(false);
    }
  }

  useEffect(() => {
    setActiveTab(detail.sections[0]?.id ?? "");
  }, [detail.report.id, detail.sections]);

  useEffect(() => {
    function saveCurrentPageContext(sessionId: string) {
      const displayTicker = symbolName ? `${detail.report.ticker} ${symbolName}` : detail.report.ticker;
      return savePageContext(sessionId, "report_detail", {
        active_report_id: detail.report.id,
        active_tab: activeTab,
        ticker: displayTicker,
        trade_date: detail.report.trade_date,
        signal: detail.report.signal
      });
    }

    function syncPageContext() {
      const sessionId = currentAgentSessionId();
      if (!sessionId) {
        return;
      }
      void saveCurrentPageContext(sessionId);
    }

    function handleContextSync(event: Event) {
      const detailEvent = (event as CustomEvent<AgentContextSyncDetail>).detail;
      if (!detailEvent?.sessionId) {
        return;
      }
      detailEvent.tasks.push(saveCurrentPageContext(detailEvent.sessionId));
    }

    syncPageContext();
    window.addEventListener(AGENT_SESSION_READY_EVENT, syncPageContext);
    window.addEventListener(AGENT_CONTEXT_SYNC_EVENT, handleContextSync);
    return () => {
      window.removeEventListener(AGENT_SESSION_READY_EVENT, syncPageContext);
      window.removeEventListener(AGENT_CONTEXT_SYNC_EVENT, handleContextSync);
    };
  }, [activeTab, detail.report.id, detail.report.signal, detail.report.ticker, detail.report.trade_date, symbolName]);

  return (
    <article className="panel hero-card report-detail">
      <header className="report-detail-header">
        <div className="report-title-row">
          <div>
            <h2 className="report-hero-title">
              <span className="mono">{detail.report.ticker}</span>
              {symbolName && <span>{symbolName}</span>}
            </h2>
            <span className="muted">
              分析日期 {detail.report.trade_date} · 共 {detail.sections.length} 个分析维度
            </span>
          </div>
          <span className={signalPillClass(detail.report.signal)}>{detail.report.signal}</span>
        </div>

        <div className="report-summary-card">
          <strong>核心结论摘要</strong>
          <p>{stripMarkdown(detail.report.summary)}</p>
        </div>

        {decision && (
          <div className="decision-card">
            <div className="decision-card-head">
              <strong>关联交易决策</strong>
              <span className={statusPillClass(decision.status)}>
                {DECISION_STATUS_LABEL[decision.status] ?? decision.status}
              </span>
            </div>
            <div className="decision-card-body">
              <span>评级 {decision.rating ?? "—"}</span>
              <span>动作 {decision.action ?? "—"}</span>
              <span>入场 {decision.entry_price ?? "—"}</span>
              <span>止损 {decision.stop_loss ?? "—"}</span>
              <span>目标 {decision.price_target ?? "—"}</span>
              <span>结算 T+{decision.settlement_days} 交易日</span>
            </div>
            {decision.status === "draft" && (
              <button className="paper-btn primary" type="button" onClick={() => void handleExecute()} disabled={executing}>
                {executing && <Loader2 className="spin" size={14} aria-hidden="true" />}
                {executing ? "执行中…" : "执行交易决策"}
              </button>
            )}
            {executeMessage && <p className="trading-message">{executeMessage}</p>}
            {executeError && <p className="form-error">{executeError}</p>}
          </div>
        )}

        {finalDecision?.summary && finalDecision.id !== active?.id && (
          <button className="summary-link" type="button" onClick={() => setActiveTab(finalDecision.id)}>
            直达最终决策章节
          </button>
        )}
      </header>

      <div className="tab-row" role="tablist" aria-label="报告章节">
        {detail.sections.map((section) => (
          <button
            key={section.id}
            id={`report-tab-${section.id}`}
            className={section.id === activeTab ? "active" : ""}
            onClick={() => setActiveTab(section.id)}
            type="button"
            role="tab"
            aria-selected={section.id === activeTab}
            aria-controls={`report-panel-${section.id}`}
          >
            {section.title}
          </button>
        ))}
      </div>

      {active ? (
        <section
          className="report-section"
          role="tabpanel"
          id={`report-panel-${active.id}`}
          aria-labelledby={`report-tab-${active.id}`}
        >
          <div className="report-section-heading">
            <h3>{active.title}</h3>
          </div>
          <div className="section-summary-box">
            <strong>章节速览</strong>
            <p>{active.summary ? stripMarkdown(active.summary) : "暂无摘要"}</p>
          </div>
          <div className="markdown-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{active.raw || active.summary || "暂无正文"}</ReactMarkdown>
          </div>
          <details className="raw-report-block">
            <summary>查看原始文本</summary>
            <pre>{active.raw || "暂无原始文本"}</pre>
          </details>
        </section>
      ) : (
        <p className="muted empty-detail">这份报告暂无可展示章节。</p>
      )}
    </article>
  );
}
