import { Bot } from "lucide-react";
import { useEffect, useState, type PropsWithChildren } from "react";
import { getHealth } from "../api/client";
import type { RouteKey } from "../App";
import { AgentDrawer } from "./AgentDrawer";
import { Sidebar } from "./Sidebar";
import { ToastViewport } from "./Toast";

type ShellProps = PropsWithChildren<{
  route: RouteKey;
  onRouteChange: (route: RouteKey) => void;
}>;

const routeMeta: Record<RouteKey, { title: string; subtitle: string }> = {
  "deep-research": {
    title: "深度投研",
    subtitle: "多智能体协同分析个股基本面、技术面与舆情，并管理每日定时投研。"
  },
  reports: {
    title: "投研报告",
    subtitle: "按标的、日期与信号检索历史报告，查阅各分析师章节并一键执行交易决策。"
  },
  "factor-lab": {
    title: "因子实验室",
    subtitle: "价量因子月度 IC、分层净值与多空组合有效性检验。"
  },
  "strategy-lab": {
    title: "策略回测",
    subtitle: "Top N 等权月度调仓回测，内含佣金与涨跌停约束。"
  },
  "paper-trading": {
    title: "模拟交易",
    subtitle: "半自动交易闭环：投研决策 → 模拟下单 → T+N 结算复盘（T+1 开盘价撮合）。"
  },
  "orders-positions": {
    title: "订单与持仓",
    subtitle: "持仓明细、风控止损目标参考与全量订单成交记录。"
  },
  "review-analytics": {
    title: "交易复盘",
    subtitle: "已结算决策胜率、超额收益（基准：沪深 300）与账户权益走势。"
  },
  settings: {
    title: "系统设置",
    subtitle: "工作区状态、本地服务连通性与行情底座同步信息。"
  }
};

export function Shell({ children, route, onRouteChange }: ShellProps) {
  const [serviceStatus, setServiceStatus] = useState<"checking" | "online" | "offline">("checking");
  const [agentOpen, setAgentOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    getHealth()
      .then(() => {
        if (mounted) {
          setServiceStatus("online");
        }
      })
      .catch(() => {
        if (mounted) {
          setServiceStatus("offline");
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  const meta = routeMeta[route];

  return (
    <div className="app-shell">
      <Sidebar route={route} onRouteChange={onRouteChange} />
      <main className="workspace" aria-labelledby="workspace-title">
        <header className="workspace-header">
          <div className="workspace-title-group">
            <h1 id="workspace-title">{meta.title}</h1>
            <p className="workspace-subtitle">{meta.subtitle}</p>
          </div>
          <div className="header-right-tools">
            <div className="market-strip" aria-label="服务与市场状态">
              <span className={`service-dot ${serviceStatus}`} aria-hidden="true" />
              <div>
                <span>A 股投研工作台</span>
                <strong>
                  {serviceStatus === "online"
                    ? "服务已连接"
                    : serviceStatus === "offline"
                      ? "后端未连接"
                      : "检测连接中…"}
                </strong>
              </div>
            </div>
            <button
              type="button"
              className="agent-trigger-btn"
              onClick={() => setAgentOpen(true)}
              aria-expanded={agentOpen}
              aria-controls="agent-drawer"
            >
              <Bot size={16} aria-hidden="true" />
              <span>AI 助手</span>
            </button>
          </div>
        </header>
        {children}
      </main>
      <AgentDrawer route={route} open={agentOpen} onOpenChange={setAgentOpen} />
      <ToastViewport />
    </div>
  );
}
