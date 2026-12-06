import type {
  AgentResponse,
  AgentSession,
  AutomationSettings,
  BacktestResponse,
  EquitySnapshot,
  ExecuteDecisionResponse,
  FactorEvalRecord,
  FactorEvalResponse,
  FactorMeta,
  RefreshResponse,
  ReportDetailResponse,
  ReportSummary,
  ResearchTask,
  StrategyRunRecord,
  StrategyTemplate,
  TradeAlert,
  TradeDecision,
  TradeSettlement,
  TradingAccountResponse,
  TradingOrder,
  WatchlistItem
} from "./types";

export const AGENT_SESSION_STORAGE_KEY = "alphamind_session_id";
export const AGENT_SESSION_READY_EVENT = "alphamind-agent-session-ready";
export const AGENT_CONTEXT_SYNC_EVENT = "alphamind-agent-context-sync";
export const AGENT_PAGE_CONTEXT_UPDATED_EVENT = "alphamind-agent-page-context-updated";

export type AgentPageContextSummary = {
  page: string;
  label: string;
};

export type AgentContextSyncDetail = {
  sessionId: string;
  tasks: Promise<unknown>[];
};

export type StockMetaItem = {
  symbol: string;
  name: string;
  industry?: string | null;
  universe?: string;
};

export type MarketSyncStatus = {
  run: {
    id: string;
    universe: string;
    status: string;
    total_symbols: number;
    done_symbols: number;
    failed_symbols: string;
    error_message?: string | null;
    started_at: string;
    finished_at?: string | null;
  } | null;
  stats: {
    symbols: number;
    bars: number;
    min_date?: string | null;
    max_date?: string | null;
  };
};

const API_BASE =
  (import.meta as ImportMeta & { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL ??
  "http://127.0.0.1:8000";

// GET 并发去重 + 短生命周期 SWR 快照：
// 1) 切页时可通过 peekCached 同步秒出上一轮数据（消除反复骨架屏闪烁），同时后台照常发起 revalidate 请求；
// 2) 任何 POST / PUT / DELETE 写操作立即清空快照，保证交易/持仓/设置数据绝不陈旧。
const inflightGets = new Map<string, Promise<unknown>>();
const swrCache = new Map<string, { value: unknown; ts: number }>();
const SWR_MAX_AGE_MS = 45_000;

export function peekCached<T>(path: string): T | undefined {
  const hit = swrCache.get(path);
  if (!hit) return undefined;
  if (Date.now() - hit.ts > SWR_MAX_AGE_MS) {
    swrCache.delete(path);
    return undefined;
  }
  return hit.value as T;
}

export function invalidateApiCache() {
  swrCache.clear();
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isGet = !init?.method || init.method === "GET";
  if (!isGet) {
    invalidateApiCache();
    const res = await fetchOnce<T>(path, init);
    invalidateApiCache();
    return res;
  }
  const existing = inflightGets.get(path) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const pending = fetchOnce<T>(path, init)
    .then((data) => {
      swrCache.set(path, { value: data, ts: Date.now() });
      return data;
    })
    .finally(() => inflightGets.delete(path));
  inflightGets.set(path, pending);
  return pending;
}

const REQUEST_TIMEOUT_MS = 30_000;

async function fetchOnce<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...init?.headers
      },
      signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒），请稍后重试`);
    }
    throw error;
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(formatApiError(text, response.statusText));
  }

  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

function formatApiError(text: string, fallback: string) {
  if (!text) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(text) as { detail?: unknown };
    return typeof parsed.detail === "string" ? parsed.detail : text;
  } catch {
    return text;
  }
}

export function createResearchTask(ticker: string, tradeDate: string) {
  return request<ResearchTask>("/api/research/tasks", {
    method: "POST",
    body: JSON.stringify({ ticker, trade_date: tradeDate })
  });
}

export function cancelResearchTask(taskId: string) {
  return request<ResearchTask>(`/api/research/tasks/${taskId}/cancel`, {
    method: "POST"
  });
}

export function listReports() {
  return request<ReportSummary[]>("/api/reports");
}

export function getReport(reportId: string) {
  return request<ReportDetailResponse>(`/api/reports/${reportId}`);
}

export function getActiveResearchTask() {
  return request<ResearchTask | null>("/api/research/tasks/active");
}

export function getResearchTask(taskId: string) {
  return request<ResearchTask>(`/api/research/tasks/${taskId}`);
}

// ---- Automation ----

/** 后端 SQLite BOOLEAN 以 0/1 返回，统一归一化为 boolean */
function normalizeEnabled<T extends { enabled: unknown }>(row: T): Omit<T, "enabled"> & { enabled: boolean } {
  return { ...row, enabled: row.enabled === 1 || row.enabled === true };
}

export function listWatchlist() {
  return request<WatchlistItem[]>("/api/automation/watchlist").then((items) =>
    items.map(normalizeEnabled)
  );
}

export function addWatchlistTicker(ticker: string) {
  return request<WatchlistItem>(`/api/automation/watchlist/${encodeURIComponent(ticker)}`, {
    method: "POST"
  }).then(normalizeEnabled);
}

export function removeWatchlistTicker(ticker: string) {
  return request<{ removed: string }>(`/api/automation/watchlist/${encodeURIComponent(ticker)}`, {
    method: "DELETE"
  });
}

export function getAutomationSettings() {
  return request<AutomationSettings>("/api/automation/settings").then(normalizeEnabled);
}

export function updateAutomationSettings(payload: { enabled?: boolean; run_time?: string }) {
  return request<AutomationSettings>("/api/automation/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).then(normalizeEnabled);
}

export function researchEventsUrl(taskId: string) {
  return `${API_BASE}/api/research/tasks/${taskId}/events`;
}

export function createAgentSession(title = "默认会话") {
  return request<AgentSession>("/api/agent/sessions", {
    method: "POST",
    body: JSON.stringify({ title })
  });
}

export function sendAgentMessage(sessionId: string, content: string) {
  return request<AgentResponse>(`/api/agent/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ content })
  });
}

export function getHealth() {
  return request<{ status: string }>("/api/health");
}

export function getMarketSymbols(universe?: string) {
  const query = universe ? `?universe=${encodeURIComponent(universe)}` : "";
  return request<StockMetaItem[]>(`/api/market/symbols${query}`);
}

export function getMarketSyncStatus(universe = "000300") {
  return request<MarketSyncStatus>(`/api/market/sync/status?universe=${encodeURIComponent(universe)}`);
}

export function startMarketSync(universe = "000300") {
  return request<MarketSyncStatus["run"]>(`/api/market/sync?universe=${encodeURIComponent(universe)}`, {
    method: "POST"
  });
}

export function savePageContext(sessionId: string, page: string, context: Record<string, unknown>) {
  const ticker = typeof context.ticker === "string" && context.ticker ? context.ticker : "";
  const tradeDate = typeof context.trade_date === "string" && context.trade_date ? context.trade_date : "";
  const pageLabel =
    page === "report_detail"
      ? `报告 · ${ticker || "详情"}${tradeDate ? ` (${tradeDate})` : ""}`
      : page === "deep_research"
        ? `深度投研${ticker ? ` · ${ticker}` : ""}`
        : page;
  window.dispatchEvent(
    new CustomEvent<AgentPageContextSummary>(AGENT_PAGE_CONTEXT_UPDATED_EVENT, {
      detail: { page, label: pageLabel }
    })
  );
  // 同步上下文属于旁路元数据，不触发交易数据缓存清空
  return fetchOnce<Record<string, unknown>>("/api/runtime/page-context", {
    method: "PUT",
    body: JSON.stringify({ session_id: sessionId, page, context })
  });
}

export function currentAgentSessionId() {
  return window.localStorage.getItem(AGENT_SESSION_STORAGE_KEY);
}

// ---- Paper Trading ----

export function getTradingAccount() {
  return request<TradingAccountResponse>("/api/trading/account");
}

export function listTradeDecisions() {
  return request<TradeDecision[]>("/api/trading/decisions");
}

export function executeTradeDecision(decisionId: string) {
  return request<ExecuteDecisionResponse>(`/api/trading/decisions/${decisionId}/execute`, {
    method: "POST"
  });
}

export function listTradingOrders() {
  return request<TradingOrder[]>("/api/trading/orders");
}

export function refreshTrading() {
  return request<RefreshResponse>("/api/trading/refresh", { method: "POST" });
}

export function listTradeSettlements() {
  return request<TradeSettlement[]>("/api/trading/settlements");
}

export function listEquitySnapshots() {
  return request<EquitySnapshot[]>("/api/trading/equity");
}

export function listTradeAlerts() {
  return request<TradeAlert[]>("/api/trading/alerts");
}

export function ackTradeAlert(alertId: string) {
  return request<TradeAlert>(`/api/trading/alerts/${alertId}/ack`, { method: "POST" });
}

export function persistAgentSessionId(sessionId: string) {
  window.localStorage.setItem(AGENT_SESSION_STORAGE_KEY, sessionId);
  window.dispatchEvent(new Event(AGENT_SESSION_READY_EVENT));
}

// ---- Factor Lab ----

export function listFactors() {
  return request<FactorMeta[]>("/api/factor/list");
}

export function evaluateFactor(payload: {
  factor: string;
  params?: Record<string, number> | null;
  start?: string | null;
  end?: string | null;
}) {
  return request<FactorEvalResponse>("/api/factor/eval", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function listFactorEvals(factor?: string) {
  const query = factor ? `?factor=${encodeURIComponent(factor)}` : "";
  return request<FactorEvalRecord[]>(`/api/factor/evals${query}`);
}

// ---- Strategy Lab ----

export function listStrategyTemplates() {
  return request<StrategyTemplate[]>("/api/strategy/templates");
}

export function runStrategyBacktest(payload: {
  name: string;
  rules: Record<string, unknown>;
  start?: string | null;
  end?: string | null;
}) {
  return request<BacktestResponse>("/api/strategy/backtest", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function listStrategyRuns(name?: string) {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  return request<StrategyRunRecord[]>(`/api/strategy/runs${query}`);
}

export function getStrategyRun(runId: string) {
  return request<StrategyRunRecord>(`/api/strategy/runs/${encodeURIComponent(runId)}`);
}

export async function requestCurrentPageContextSync(sessionId: string) {
  const detail: AgentContextSyncDetail = { sessionId, tasks: [] };
  window.dispatchEvent(new CustomEvent<AgentContextSyncDetail>(AGENT_CONTEXT_SYNC_EVENT, { detail }));
  await Promise.allSettled(detail.tasks);
}
