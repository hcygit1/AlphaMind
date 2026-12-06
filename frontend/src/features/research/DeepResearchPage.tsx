import { ArrowUpRight, CalendarDays, CircleStop, LoaderCircle, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AGENT_CONTEXT_SYNC_EVENT,
  AGENT_SESSION_READY_EVENT,
  cancelResearchTask,
  createResearchTask,
  currentAgentSessionId,
  getActiveResearchTask,
  getResearchTask,
  researchEventsUrl,
  savePageContext,
  type AgentContextSyncDetail
} from "../../api/client";
import type { ResearchProgressEvent, ResearchTask } from "../../api/types";
import { navigateToRoute } from "../../App";
import { showToast } from "../../components/Toast";
import { resolveSymbolName, useSymbolMap } from "../../lib/symbols";
import { AutomationPanel } from "./AutomationPanel";

function todayLocalISO() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function nowTimeStr() {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

const defaultTradeDate = todayLocalISO();

const statusLabels: Record<ResearchTask["status"], string> = {
  pending: "等待中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已中断"
};

type ProgressLogItem = {
  id: number;
  time: string;
  message: string;
};

let progressSeq = 0;

export function DeepResearchPage() {
  const symbolMap = useSymbolMap();
  const [ticker, setTicker] = useState("300750");
  const [tradeDate, setTradeDate] = useState(defaultTradeDate);
  const [task, setTask] = useState<ResearchTask | null>(null);
  const [events, setEvents] = useState<ProgressLogItem[]>([]);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [loadingActiveTask, setLoadingActiveTask] = useState(true);
  const streamRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const taskRef = useRef<ResearchTask | null>(null);
  taskRef.current = task;
  const isTaskActive = task?.status === "pending" || task?.status === "running";
  const isBusy = submitting || isTaskActive || cancelling;
  const primaryActionLabel = submitting ? "正在创建…" : isTaskActive ? "执行中…" : "启动深度投研";
  const showPrimarySpinner = submitting || isTaskActive;
  const statusClass =
    task?.status === "failed"
      ? "danger"
      : task?.status === "cancelled" || task?.status === "pending" || task?.status === "running"
        ? "warning"
        : task?.status === "completed"
          ? ""
          : "neutral";

  const matchedInputName = resolveSymbolName(ticker.trim(), symbolMap);
  const taskSymbolName = task ? resolveSymbolName(task.ticker, symbolMap) : "";

  useEffect(() => {
    return () => {
      streamRef.current?.close();
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    async function restoreActiveTask() {
      setLoadingActiveTask(true);
      try {
        const activeTask = await getActiveResearchTask();
        if (!mounted) {
          return;
        }
        if (activeTask) {
          setTask(activeTask);
          setEvents([{ id: progressSeq++, time: nowTimeStr(), message: "已恢复正在运行的深度投研任务。" }]);
          openProgressStream(activeTask.id);
        }
      } catch (exc) {
        if (mounted) {
          setError(exc instanceof Error ? exc.message : String(exc));
        }
      } finally {
        if (mounted) {
          setLoadingActiveTask(false);
        }
      }
    }

    void restoreActiveTask();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    function saveCurrentPageContext(sessionId: string) {
      const displayTicker = matchedInputName ? `${ticker} ${matchedInputName}` : ticker;
      return savePageContext(sessionId, "deep_research", {
        ticker: displayTicker,
        trade_date: tradeDate,
        task_id: task?.id,
        report_id: task?.report_id,
        status: task?.status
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
      const detail = (event as CustomEvent<AgentContextSyncDetail>).detail;
      if (!detail?.sessionId) {
        return;
      }
      detail.tasks.push(saveCurrentPageContext(detail.sessionId));
    }

    const timer = window.setTimeout(syncPageContext, 600);
    window.addEventListener(AGENT_SESSION_READY_EVENT, syncPageContext);
    window.addEventListener(AGENT_CONTEXT_SYNC_EVENT, handleContextSync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(AGENT_SESSION_READY_EVENT, syncPageContext);
      window.removeEventListener(AGENT_CONTEXT_SYNC_EVENT, handleContextSync);
    };
  }, [ticker, matchedInputName, tradeDate, task?.id, task?.report_id, task?.status]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy) {
      return;
    }
    streamRef.current?.close();
    setError("");
    setEvents([]);
    setSubmitting(true);

    try {
      const created = await createResearchTask(ticker.trim(), tradeDate);
      setTask(created);
      showToast(`已启动 ${created.ticker} 的深度投研任务`, "info");
      openProgressStream(created.id);
    } catch (exc) {
      setTask(null);
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!task || !isTaskActive) {
      return;
    }
    setError("");
    setCancelling(true);
    try {
      const cancelled = await cancelResearchTask(task.id);
      setTask(cancelled);
      setEvents((current) =>
        current[current.length - 1]?.message === "任务已中断"
          ? current
          : [...current, { id: progressSeq++, time: nowTimeStr(), message: "任务已中断" }]
      );
      showToast("研究任务已中断", "info");
      streamRef.current?.close();
      streamRef.current = null;
    } catch (exc) {
      const msg = exc instanceof Error ? exc.message : String(exc);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setCancelling(false);
    }
  }

  function openProgressStream(taskId: string) {
    streamRef.current?.close();
    const stream = new EventSource(researchEventsUrl(taskId));
    streamRef.current = stream;

    stream.addEventListener("research_progress", (message) => {
      let payload: ResearchProgressEvent;
      try {
        payload = JSON.parse((message as MessageEvent<string>).data) as ResearchProgressEvent;
      } catch {
        return;
      }
      setEvents((current) => [...current, { id: progressSeq++, time: nowTimeStr(), message: payload.message }]);
      setTask((current) =>
        current
          ? {
              ...current,
              status: payload.status,
              progress_stage: payload.stage ?? current.progress_stage,
              report_id: payload.payload?.report_id ?? current.report_id,
              error_message:
                payload.status === "failed" || payload.status === "cancelled"
                  ? payload.message
                  : current.error_message
            }
          : current
      );

      if (payload.status === "completed" || payload.status === "failed" || payload.status === "cancelled") {
        stream.close();
        streamRef.current = null;
        if (payload.status === "completed") {
          showToast("深度投研已完成，可点击查看报告", "success");
          void getResearchTask(taskId)
            .then((finalTask) =>
              setTask((current) => (current?.id === finalTask.id ? finalTask : current))
            )
            .catch(() => undefined);
        }
      }
    });

    stream.onerror = () => {
      stream.close();
      streamRef.current = null;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        const current = taskRef.current;
        if (current?.id === taskId && (current.status === "pending" || current.status === "running")) {
          openProgressStream(taskId);
        }
      }, 3000);
    };
  }

  return (
    <section className="page-grid" aria-label="深度投研工作区">
      <div className="panel hero-card research-panel">
        <div className="panel-heading">
          <div>
            <h2>启动研究</h2>
            <p>输入股票代码或简称与分析日期，生成完整的多智能体投研报告。</p>
          </div>
          {(loadingActiveTask || task) && (
            <span className={`status-pill ${statusClass}`.trim()}>
              {loadingActiveTask ? "同步中" : statusLabels[task!.status]}
            </span>
          )}
        </div>
        <form className="research-form" onSubmit={handleSubmit}>
          <label>
            <span className="field-label-row">
              <span>股票代码 / 名称</span>
              {matchedInputName && <em className="field-symbol-preview">{matchedInputName}</em>}
            </span>
            <div className="field-with-icon">
              <Search size={17} aria-hidden="true" />
              <input
                placeholder="例如 300750 或 宁德时代"
                value={ticker}
                onChange={(event) => setTicker(event.target.value)}
                disabled={isBusy || loadingActiveTask}
                required
              />
            </div>
          </label>
          <label>
            <span>分析日期</span>
            <div className="field-with-icon">
              <CalendarDays size={17} aria-hidden="true" />
              <input
                type="date"
                value={tradeDate}
                onChange={(event) => setTradeDate(event.target.value)}
                disabled={isBusy || loadingActiveTask}
                required
              />
            </div>
          </label>
          {error && <p className="form-error">{error}</p>}
          <div className="form-actions">
            <button className="primary-action" type="submit" disabled={isBusy || loadingActiveTask}>
              {showPrimarySpinner && <LoaderCircle className="button-spinner" size={16} aria-hidden="true" />}
              {primaryActionLabel}
            </button>
            {isTaskActive && (
              <button
                className="secondary-action cancel-action"
                type="button"
                onClick={handleCancel}
                disabled={cancelling}
              >
                {cancelling ? (
                  <LoaderCircle className="button-spinner" size={16} aria-hidden="true" />
                ) : (
                  <CircleStop size={16} aria-hidden="true" />
                )}
                {cancelling ? "中断中…" : "中断"}
              </button>
            )}
          </div>
          <p className="muted form-footnote">使用当前后端默认模型与多智能体研究流；切换页面不会中断后台任务。</p>
        </form>
      </div>

      <div className="panel progress-panel">
        <div className="panel-heading compact">
          <h2>研究队列</h2>
          {task && <span className={`status-pill ${statusClass}`.trim()}>{statusLabels[task.status]}</span>}
        </div>
        {task ? (
          <div className="task-status">
            <div className="task-state-banner">
              <div>
                <strong>
                  <span className="mono">{task.ticker}</span>
                  {taskSymbolName ? ` ${taskSymbolName}` : ""} · {task.trade_date}
                </strong>
                <span className="muted">{task.progress_stage ?? "等待阶段更新"}</span>
              </div>
              {task.report_id && (
                <button
                  type="button"
                  className="paper-btn primary"
                  onClick={() => navigateToRoute("reports", { id: task.report_id! })}
                >
                  查看报告
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            {task.total_tokens != null && task.total_tokens > 0 && (
              <div className="task-token-bar">
                <span>Token 用量</span>
                <strong>
                  共 {task.total_tokens.toLocaleString("zh-CN")}（输入 {task.prompt_tokens?.toLocaleString("zh-CN") ?? 0}{" "}
                  / 输出 {task.completion_tokens?.toLocaleString("zh-CN") ?? 0}）
                </strong>
              </div>
            )}

            <div className="research-steps" aria-label="任务阶段">
              {buildTaskSteps(task).map((step) => (
                <div className={"research-step " + step.status} key={step.label}>
                  <span />
                  <div>
                    <strong>{step.label}</strong>
                    <p>{step.description}</p>
                  </div>
                </div>
              ))}
            </div>
            {isTaskActive && (
              <p className="task-note">
                后台正在执行深度投研。你可以切换到其他页面浏览报告或持仓，返回后会自动恢复进度连接。
              </p>
            )}
            {task.error_message && <p className="form-error">{task.error_message}</p>}
          </div>
        ) : null}

        <ol className="timeline progress-events">
          {(events.length
            ? events
            : [{ id: -1, time: "", message: "提交研究任务后，这里会实时推送分析阶段与状态日志。" }]
          ).map((item, index) => (
            <li key={item.id}>
              <span />
              <div>
                {events.length > 0 && (
                  <div className="timeline-head">
                    <strong>进度 {index + 1}</strong>
                    {item.time && <time className="muted">{item.time}</time>}
                  </div>
                )}
                <p>{item.message}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <AutomationPanel />
    </section>
  );
}

function buildTaskSteps(task: ResearchTask) {
  const runningOrDone = ["running", "completed", "failed", "cancelled"].includes(task.status);
  const terminal = ["completed", "failed", "cancelled"].includes(task.status);
  return [
    {
      label: "任务创建",
      description: "任务已进入研究队列。",
      status: "done"
    },
    {
      label: "开始运行",
      description: runningOrDone ? "后端已开始执行多智能体工作流。" : "等待后端调度。",
      status: runningOrDone ? "done" : "active"
    },
    {
      label: "当前阶段",
      description: task.progress_stage ?? "等待阶段更新。",
      status: task.status === "running" ? "active" : terminal ? "done" : "pending"
    },
    {
      label: "任务结果",
      description:
        task.status === "completed"
          ? "报告已生成，点击上方「查看报告」即可阅读详情。"
          : task.status === "failed"
            ? "任务失败，请查看下方错误信息。"
            : task.status === "cancelled"
              ? "任务已中断，不会生成报告。"
              : "等待最终投资决策。",
      status: terminal ? (task.status === "completed" ? "done" : "stopped") : "pending"
    }
  ];
}
