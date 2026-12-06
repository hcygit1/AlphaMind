// 展示层通用格式化与状态映射，多个页面共享。

export const DECISION_STATUS_LABEL: Record<string, string> = {
  draft: "待执行",
  executing: "执行中",
  executed: "已执行",
  skipped: "已跳过",
  blocked: "已拦截",
  rejected: "已拒绝",
  failed: "执行失败",
  settled: "已结算"
};

export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending: "待成交",
  filled: "已成交",
  rejected: "已拒绝",
  cancelled: "已取消"
};

export function money(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function pct(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  return `${(value * 100).toFixed(2)}%`;
}

/** 收益率正负 → A 股红涨绿跌样式类。 */
export function returnClass(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) {
    return "";
  }
  return value > 0 ? "return-up" : "return-down";
}

/** 报告信号（Buy / Hold / Sell）→ pill 颜色。 */
export function signalPillClass(signal: string | null | undefined): string {
  const norm = (signal ?? "").trim().toLowerCase();
  if (norm.includes("buy") || norm.includes("买")) {
    return "status-pill";
  }
  if (norm.includes("sell") || norm.includes("卖")) {
    return "status-pill danger";
  }
  if (norm.includes("hold") || norm.includes("持有") || norm.includes("观望")) {
    return "status-pill warning";
  }
  return "status-pill neutral";
}

/** 订单 / 决策状态 → pill 颜色。 */
export function statusPillClass(status: string): string {
  if (status === "rejected" || status === "cancelled" || status === "blocked" || status === "failed") {
    return "status-pill danger";
  }
  if (status === "pending" || status === "draft" || status === "executing") {
    return "status-pill warning";
  }
  if (status === "filled" || status === "executed" || status === "settled") {
    return "status-pill";
  }
  return "status-pill neutral";
}

/** 结算结果（赢 / 亏 / 持平）→ pill 颜色。 */
export function outcomePillClass(outcome: string): string {
  if (outcome.includes("输") || outcome.includes("亏")) {
    return "status-pill danger";
  }
  if (outcome.includes("赢") || outcome.includes("盈") || outcome.includes("胜")) {
    return "status-pill";
  }
  return "status-pill neutral";
}

/** 摘要等纯文本场景：去掉 Markdown 标记（加粗、标题、反引号、链接），保留可读内容。 */
export function stripMarkdown(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|`)(.*?)\1/g, "$2")
    .replace(/\s{2,}/g, " ")
    .trim();
}
