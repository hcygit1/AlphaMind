import { Database, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getHealth, getMarketSyncStatus, startMarketSync, type MarketSyncStatus } from "../../api/client";
import { showToast } from "../../components/Toast";

const SYNC_STATUS_LABEL: Record<string, string> = {
  completed: "同步完成",
  running: "同步进行中",
  failed: "同步中断"
};

export function SettingsPage() {
  const [health, setHealth] = useState<"checking" | "online" | "offline">("checking");
  const [syncInfo, setSyncInfo] = useState<MarketSyncStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadStatus = useCallback(async (notify = false) => {
    setRefreshing(true);
    try {
      await getHealth();
      setHealth("online");
      try {
        const status = await getMarketSyncStatus("000300");
        setSyncInfo(status);
      } catch {
        setSyncInfo(null);
      }
      if (notify) {
        showToast("服务与行情状态检测完成", "success");
      }
    } catch {
      setHealth("offline");
      setSyncInfo(null);
      if (notify) {
        showToast("无法连接到后端 API 服务", "error");
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  async function handleStartSync() {
    setSyncing(true);
    try {
      await startMarketSync("000300");
      showToast("已触发沪深 300 成分股行情后台同步", "success");
      await loadStatus(false);
    } catch (exc) {
      showToast(exc instanceof Error ? exc.message : String(exc), "error");
    } finally {
      setSyncing(false);
    }
  }

  const run = syncInfo?.run ?? null;
  const stats = syncInfo?.stats ?? null;
  const isSyncRunning = run?.status === "running";

  return (
    <section className="trading-workspace" aria-label="系统设置">
      <div className="paper-topbar">
        <span className="muted">本地部署工作区状态与量化行情底座概览</span>
        <div className="topbar-actions">
          <button
            className="paper-btn"
            type="button"
            onClick={() => void loadStatus(true)}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="spin" size={15} aria-hidden="true" />
            ) : (
              <RefreshCw size={15} aria-hidden="true" />
            )}
            重新检测
          </button>
          {health === "online" && (
            <button
              className="paper-btn primary"
              type="button"
              onClick={() => void handleStartSync()}
              disabled={syncing || isSyncRunning}
            >
              {syncing || isSyncRunning ? (
                <Loader2 className="spin" size={15} aria-hidden="true" />
              ) : (
                <Database size={15} aria-hidden="true" />
              )}
              {isSyncRunning ? "行情同步中…" : "同步沪深 300 行情"}
            </button>
          )}
        </div>
      </div>

      <div className="page-grid settings-grid">
        <div className="panel">
          <div className="panel-heading compact">
            <h2>工作区身份与存储</h2>
            <span className="status-pill neutral">本地模式</span>
          </div>
          <dl className="settings-list">
            <dt>用户标识</dt>
            <dd className="mono">default_user</dd>
            <dt>当前工作区</dt>
            <dd className="mono">default_workspace</dd>
            <dt>持久化引擎</dt>
            <dd>SQLite (WAL 并发模式) + 本地报告目录</dd>
            <dt>支持模块</dt>
            <dd>7 分析师投研流 · 因子检验 · 策略回测 · T+1 模拟撮合</dd>
          </dl>
        </div>

        <div className="panel hero-card">
          <div className="panel-heading compact">
            <h2>服务与行情底座</h2>
            <span
              className={
                health === "online"
                  ? "status-pill"
                  : health === "offline"
                    ? "status-pill danger"
                    : "status-pill warning"
              }
            >
              {health === "online" ? "运行中" : health === "offline" ? "未连接" : "检测中"}
            </span>
          </div>
          <dl className="settings-list">
            <dt>后端 API</dt>
            <dd>
              {health === "online"
                ? "已连接（/api/health 响应正常）"
                : health === "offline"
                  ? "未检测到运行中的后端实例"
                  : "检测中…"}
            </dd>
            <dt>股票池规模</dt>
            <dd>
              {stats && stats.symbols > 0
                ? `${stats.symbols.toLocaleString("zh-CN")} 只成分股 · ${stats.bars.toLocaleString("zh-CN")} 条日线`
                : "尚未同步行情数据"}
            </dd>
            <dt>日线覆盖区间</dt>
            <dd className="mono">
              {stats?.min_date && stats?.max_date ? `${stats.min_date} ~ ${stats.max_date}` : "—"}
            </dd>
            <dt>最近同步任务</dt>
            <dd>
              {run && run.status
                ? `${SYNC_STATUS_LABEL[run.status] ?? run.status}（${run.done_symbols ?? 0}/${run.total_symbols ?? 0} 只${
                    run.finished_at ? ` · ${run.finished_at}` : ""
                  }）`
                : "暂无同步记录"}
            </dd>
          </dl>
        </div>
      </div>
    </section>
  );
}
