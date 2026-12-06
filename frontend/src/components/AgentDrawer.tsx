import { RotateCcw, SendHorizonal, Sparkles, X } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AGENT_PAGE_CONTEXT_UPDATED_EVENT,
  createAgentSession,
  currentAgentSessionId,
  persistAgentSessionId,
  requestCurrentPageContextSync,
  sendAgentMessage,
  type AgentPageContextSummary
} from "../api/client";
import type { AgentSession, AgentToolCard } from "../api/types";
import type { RouteKey } from "../App";

// 会话创建的并发去重：StrictMode 双挂载时只发一次创建请求
let agentSessionPromise: Promise<AgentSession> | null = null;

function ensureAgentSession() {
  if (!agentSessionPromise) {
    agentSessionPromise = createAgentSession();
    agentSessionPromise.catch(() => {
      agentSessionPromise = null;
    });
  }
  return agentSessionPromise;
}

// 本地消息自增 id：让列表 key 不依赖数组下标
let messageSeq = 0;

type AgentMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  toolCards?: AgentToolCard[];
};

const ROUTE_CONTEXT_LABEL: Record<RouteKey, string> = {
  "deep-research": "深度投研",
  reports: "投研报告",
  "factor-lab": "因子实验室",
  "strategy-lab": "策略回测",
  "paper-trading": "模拟交易",
  "orders-positions": "订单与持仓",
  "review-analytics": "交易复盘",
  settings: "系统设置"
};

const QUICK_PROMPTS: Record<RouteKey, string[]> = {
  "deep-research": ["帮我解读当前投研进度", "查一下我的持仓和待执行决策"],
  reports: ["总结当前报告的核心结论与风险点", "这份报告适合现在执行交易决策吗？"],
  "factor-lab": ["怎么看当前因子的 IC 与分层单调性？", "查一下最近保存的因子评价"],
  "strategy-lab": ["分析一下当前策略回测的收益与回撤", "有什么降低换手率的改进思路？"],
  "paper-trading": ["查一下我的持仓与待执行决策", "最近模拟账户的盈亏和告警情况"],
  "orders-positions": ["查一下我的持仓和最近订单状态", "当前仓位集中度如何？"],
  "review-analytics": ["总结最近已结算决策的胜率和超额表现", "查一下模拟账户净值变化"],
  settings: ["查一下我的模拟账户状态", "最近生成了哪些投研报告？"]
};

function createWelcomeMessage(): AgentMessage {
  return {
    id: messageSeq++,
    role: "assistant",
    content: "我可以帮你**总结当前报告**、**查询持仓与待执行决策**，或直接启动深度投研任务。"
  };
}

export function AgentDrawer({
  route,
  open,
  onOpenChange
}: {
  route: RouteKey;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [sessionId, setSessionId] = useState("");
  const [contextLabel, setContextLabel] = useState(ROUTE_CONTEXT_LABEL[route]);
  const [messages, setMessages] = useState<AgentMessage[]>(() => [createWelcomeMessage()]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setContextLabel(ROUTE_CONTEXT_LABEL[route]);
  }, [route]);

  useEffect(() => {
    function handleContextUpdate(event: Event) {
      const detail = (event as CustomEvent<AgentPageContextSummary>).detail;
      if (detail?.label) {
        setContextLabel(detail.label);
      }
    }
    window.addEventListener(AGENT_PAGE_CONTEXT_UPDATED_EVENT, handleContextUpdate);
    return () => window.removeEventListener(AGENT_PAGE_CONTEXT_UPDATED_EVENT, handleContextUpdate);
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    inputRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onOpenChange(false);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, busy, open]);

  useEffect(() => {
    const existing = currentAgentSessionId();
    if (existing) {
      setSessionId(existing);
      return;
    }

    let mounted = true;
    ensureAgentSession()
      .then((session) => {
        if (!mounted) {
          return;
        }
        setSessionId(session.id);
        persistAgentSessionId(session.id);
      })
      .catch((exc) => {
        if (mounted) {
          setError(exc instanceof Error ? exc.message : String(exc));
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  async function submitPrompt(rawContent: string) {
    const content = rawContent.trim();
    if (!content || !sessionId || busy) {
      return;
    }

    setMessages((current) => [...current, { id: messageSeq++, role: "user", content }]);
    setInput("");
    setError("");
    setBusy(true);

    try {
      const response = await sendWithSession(sessionId, content);
      appendAssistantResponse(response.content, response.tool_cards);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitPrompt(input);
  }

  async function handleResetSession() {
    if (busy) {
      return;
    }
    setError("");
    setBusy(true);
    try {
      const session = await createAgentSession();
      agentSessionPromise = Promise.resolve(session);
      setSessionId(session.id);
      persistAgentSessionId(session.id);
      setMessages([createWelcomeMessage()]);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
    }
  }

  async function sendWithSession(activeSessionId: string, content: string) {
    await requestCurrentPageContextSync(activeSessionId);

    try {
      return await sendAgentMessage(activeSessionId, content);
    } catch (exc) {
      if (!(exc instanceof Error) || !exc.message.includes("Agent session not found")) {
        throw exc;
      }

      const session = await createAgentSession();
      setSessionId(session.id);
      persistAgentSessionId(session.id);
      await requestCurrentPageContextSync(session.id);
      return sendAgentMessage(session.id, content);
    }
  }

  function appendAssistantResponse(content: string, toolCards: AgentToolCard[]) {
    setMessages((current) => [
      ...current,
      {
        id: messageSeq++,
        role: "assistant",
        content,
        toolCards
      }
    ]);
  }

  const quickPrompts = QUICK_PROMPTS[route];

  if (!open) {
    return null;
  }

  return (
    <>
      <div className="agent-backdrop" onClick={() => onOpenChange(false)} aria-hidden="true" />
      <aside
        id="agent-drawer"
        className="agent-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="AlphaMind 助手"
      >
        <header className="agent-header">
          <div>
            <strong>AlphaMind Agent</strong>
            <span>{sessionId ? "结合当前页面上下文回答问题、总结报告与查询交易。" : "正在准备会话…"}</span>
          </div>
          <div className="agent-header-actions">
            <button
              className="icon-button"
              onClick={() => void handleResetSession()}
              disabled={busy}
              type="button"
              aria-label="新建会话"
              title="新建会话"
            >
              <RotateCcw size={16} aria-hidden="true" />
            </button>
            <button
              className="icon-button"
              onClick={() => onOpenChange(false)}
              type="button"
              aria-label="关闭助手"
              title="关闭 (Esc)"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

            <div className="agent-context">
              <span>当前上下文</span>
              <strong>{contextLabel}</strong>
            </div>

            <div className="agent-messages" aria-live="polite">
              {messages.map((message, index) => (
                <div
                  key={message.id}
                  className={message.role === "assistant" ? "assistant-message" : "user-message"}
                >
                  {message.role === "assistant" ? (
                    <div className="agent-markdown">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
                    </div>
                  ) : (
                    <p>{message.content}</p>
                  )}
                  {message.toolCards?.map((card, cardIdx) => (
                    <div className="tool-card" key={`${card.type}-${card.status ?? "pending"}-${index}-${cardIdx}`}>
                      <span>{card.type}</span>
                      <strong>{card.status ?? "completed"}</strong>
                    </div>
                  ))}
                </div>
              ))}

              {busy && (
                <div className="assistant-message agent-thinking" role="status">
                  <Sparkles size={15} className="spin" aria-hidden="true" />
                  <span>正在思考与查询上下文…</span>
                </div>
              )}

              {error && <p className="agent-error">{error}</p>}
              <div ref={messagesEndRef} />
            </div>

            {messages.length <= 1 && !busy && (
              <div className="agent-quick-prompts" aria-label="快捷提问">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="agent-chip"
                    disabled={!sessionId}
                    onClick={() => void submitPrompt(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            <form className="agent-input" onSubmit={handleSubmit}>
              <label className="sr-only" htmlFor="agent-message">
                输入问题
              </label>
              <input
                ref={inputRef}
                id="agent-message"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="输入问题，例如：查一下我的持仓…"
                disabled={!sessionId || busy}
              />
              <button type="submit" aria-label="发送消息" disabled={!sessionId || busy || !input.trim()}>
                <SendHorizonal size={17} aria-hidden="true" />
                <span>{busy ? "发送中" : "发送"}</span>
              </button>
            </form>
          </aside>
    </>
  );
}
