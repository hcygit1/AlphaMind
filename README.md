<p align="center">
  <img src="assets/header-banner.svg" width="100%" alt="AlphaMind — A 股多 Agent 智能投研系统"/>
</p>

<p align="center">
  基于 <a href="https://github.com/TauricResearch/TradingAgents">TauricResearch/TradingAgents</a> 架构深度特化<br>
  全 Apache 2.0 开源 · pip install 即跑 · 零外部服务依赖
</p>

<p align="center">
  <a href="https://readme-typing-svg.demolab.com"><img src="https://readme-typing-svg.demolab.com?font=Noto+Sans+SC&weight=500&size=16&duration=3200&pause=900&color=147D6F&center=true&vCenter=true&random=false&width=640&height=44&lines=7+AI+Analysts+%C2%B7+Bull%2FBear+%E8%BE%A9%E8%AE%BA+%C2%B7+Portfolio+Manager+%E7%BB%88%E5%B1%80%E5%86%B3%E7%AD%96;T%2B1+%E6%92%AE%E5%90%88+%C2%B7+%E6%B6%A8%E8%B7%8C%E5%81%9C+%C2%B7+%E6%89%8B%E6%95%B0%E7%BA%A6%E6%9D%9F+%C2%B7+A+%E8%82%A1%E4%BA%A4%E6%98%93%E8%A7%84%E5%88%99%E5%85%A8%E4%BB%BF%E7%9C%9F;A+%E8%82%A1%E5%85%A8%E5%85%8D%E8%B4%B9%E6%95%B0%E6%8D%AE%E6%BA%90+%C2%B7+%E9%9B%B6%E7%A7%AF%E5%88%86%E5%A2%99+%C2%B7+%E9%9B%B6+API+Key" alt="typing"/></a>
</p>

<p align="center">
  <a href="https://github.com/hcygit1/AlphaMind/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/hcygit1/AlphaMind?style=flat-square&color=147d6f"/></a>
  <a href="https://github.com/hcygit1/AlphaMind/network/members"><img alt="Forks" src="https://img.shields.io/github/forks/hcygit1/AlphaMind?style=flat-square&color=147d6f"/></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/License-Apache_2.0-147d6f?style=flat-square"/></a>
  <a href="https://arxiv.org/abs/2412.20138"><img alt="论文" src="https://img.shields.io/badge/arXiv-2412.20138-b31b1b?style=flat-square"/></a>
  <img alt="Python" src="https://img.shields.io/badge/Python-3.10%2B-3776ab?style=flat-square&logo=python&logoColor=white"/>
  <img alt="LangGraph" src="https://img.shields.io/badge/LangGraph-Orchestration-147d6f?style=flat-square&logo=langchain&logoColor=white"/>
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-Server-009688?style=flat-square&logo=fastapi&logoColor=white"/>
  <img alt="React" src="https://img.shields.io/badge/React%20%2B%20Vite-Workbench-61dafb?style=flat-square&logo=react&logoColor=white"/>
</p>

<p align="center">
  <b>⚠️ 免责声明：本项目仅供学习研究与技术演示，不构成任何投资建议。投资决策请咨询持牌专业机构。</b>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-pipeline-dark.svg">
    <img src="assets/hero-pipeline-light.svg" width="100%" alt="AlphaMind 决策流水线：7 Analyst → Bull/Bear 辩论 → Research Manager → Trader → 三方风险辩论 → Portfolio Manager"/>
  </picture>
</p>

---

## 目录

- [为什么做 AlphaMind](#为什么做-alphamind)
- [与上游对比](#与上游对比)
- [架构概览](#架构概览)
- [7 个 Analyst 角色](#7-个-analyst-角色)
- [数据源](#数据源)
- [快速开始](#快速开始)
- [Web UI](#web-ui)
- [配置说明](#配置说明)
- [项目结构](#项目结构)
- [致谢](#致谢)
- [许可证](#许可证)

---

## 为什么做 AlphaMind

原版 TradingAgents 是一个出色的多 Agent 投研框架，但它针对美股设计：数据走 Yahoo Finance / Alpha Vantage，分析师不懂 A 股制度，辩论和决策完全面向美股市场。

**AlphaMind 的目标**：把 TradingAgents 的多 Agent 辩论架构真正落地到 A 股，不是简单翻译，而是从数据层、Agent 角色、交易规则三个维度做深度特化。

### 核心改造

| 维度 | 原版 | AlphaMind |
|------|------|---------|
| **数据源** | Yahoo Finance / Alpha Vantage | mootdx + 东财 + 新浪 + 同花顺（全免费直连） |
| **Analyst 角色** | 4 个（市场/情绪/新闻/基本面） | **7 个**（+政策分析师/游资追踪/解禁监控） |
| **交易规则** | 美股（T+0、无涨跌停） | A 股（T+1、涨跌停、最小手数、交易时段） |
| **输出语言** | 英文 | 中文报告（内部辩论保持英文以保证推理质量） |
| **Alpha 基准** | SPY | 沪深 300（CSI 300） |

---

## 与上游对比

| 特性 | 原版 TradingAgents | **AlphaMind** |
|------|-------------------|-------------|
| 许可证 | Apache 2.0 | **全 Apache 2.0** |
| 部署依赖 | pip install | **开箱即用** |
| A 股数据 | ❌ | **mootdx + 东财 + 新浪 + 同花顺（直连 HTTP）** |
| A 股特化角色 | ❌ | **政策/游资/解禁 3 个深度角色** |
| A 股交易约束 | ❌ | **T+1/涨跌停/手数/ST 全覆盖** |

---

## 架构概览

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
    <img src="assets/architecture-light.svg" width="100%" alt="AlphaMind 架构：React 前端 → FastAPI 服务层 → LangGraph 编排引擎 → SQLite / A 股数据源 / LLM 提供方"/>
  </picture>
</p>

**双 LLM 设计**：

- `quick_think_llm`：所有 Analyst、Researcher、Trader、Risk Debater
- `deep_think_llm`：Research Manager 和 Portfolio Manager（需要综合全局信息做决策）

---

## 7 个 Analyst 角色

### 原版 4 角色（A 股适配）

| 角色 | 职责 | 数据工具 |
|------|------|---------|
| 🏪 市场分析师 | K 线形态、技术指标、量价分析 | `get_stock_data`, `get_indicators` |
| 💬 舆情分析师 | 社交媒体情绪、散户讨论热度 | `get_news` |
| 📰 新闻分析师 | 行业新闻、公告、宏观事件 | `get_news`, `get_global_news`, `get_insider_transactions` |
| 📊 基本面分析师 | 财报三表、盈利能力、估值 | `get_fundamentals`, `get_balance_sheet`, `get_cashflow`, `get_income_statement` |

### A 股特化 3 角色（新增）

| 角色 | 职责 | 数据工具 | 为什么需要 |
|------|------|---------|-----------|
| 🏛️ 政策分析师 | 监管政策、产业政策、窗口指导 | `get_news`, `get_global_news` | A 股是政策市，政策变化直接影响板块轮动 |
| 🔥 游资追踪师 | 龙虎榜、大单流向、主力资金动态 | `get_stock_data`, `get_news`, `get_insider_transactions` | 游资是 A 股短线定价的核心力量 |
| 🔓 解禁监控师 | 限售股解禁、大股东减持、股权质押 | `get_insider_transactions`, `get_news`, `get_fundamentals` | 解禁是 A 股特有的重大供给冲击因素 |

所有 7 个 Analyst 的报告会流入后续的 Bull/Bear 辩论和三方风险辩论，确保 A 股特色因素贯穿整条决策链。

---

## 数据源

全部免费，无需 API Key，无积分墙：

| 来源 | 协议 | 提供内容 |
|------|------|---------|
| **mootdx** | TCP 7709 | OHLCV K 线、财务快照、F10 文本 |
| **腾讯财经** | HTTP (`qt.gtimg.cn`) | PE / PB / 市值 / 换手率（实时） |
| **东方财富** | HTTP (datacenter / push2) | 龙虎榜、限售解禁、板块行情、个股信息 |
| **新浪财经** | HTTP | K 线历史、财报三表 |
| **同花顺** | HTTP (10jqka) | EPS 一致预期 |
| **财联社** | HTTP (cls.cn) | 全球财经快讯 |
| **百度股市通** | HTTP (finance.pae.baidu) | 概念板块分类、资金流向 |

> 完全不依赖 Tushare（积分墙）、Alpha Vantage（海外 API）、Yahoo Finance（不支持 A 股）。

---

## 快速开始

### 1. 环境准备

```bash
# Python >= 3.10
git clone https://github.com/hcygit1/AlphaMind.git
cd AlphaMind
pip install -e .

# 如需使用 Google Gemini 模型（可选）：
pip install -e ".[google]"
```

### 2. 配置 LLM

> **必须使用 API Key**，不能用 Claude/ChatGPT 订阅版。每次分析需 30-50 次 LLM 调用，只有 API 模式支持。

在项目根目录创建 `.env` 文件，按你选择的供应商配置（展开查看全部方案）：

<details>
<summary><b>LLM 供应商配置（MiniMax / DeepSeek / 智谱 / 通义 / OpenAI / Anthropic / Kimi）</b></summary>

```bash
# ── 方案 A：MiniMax（推荐，国内直连，性价比高）──────────
MINIMAX_API_KEY=sk-xxx
# 申请地址：https://platform.minimaxi.com/

# ── 方案 B：DeepSeek ─────────────────────────────────
DEEPSEEK_API_KEY=sk-xxx
# 申请地址：https://platform.deepseek.com/

# ── 方案 C：智谱 GLM ─────────────────────────────────
ZHIPU_API_KEY=xxx
# 申请地址：https://open.bigmodel.cn/

# ── 方案 D：通义千问 Qwen ────────────────────────────
DASHSCOPE_API_KEY=sk-xxx
# 申请地址：https://dashscope.console.aliyun.com/

# ── 方案 E：OpenAI ───────────────────────────────────
OPENAI_API_KEY=sk-xxx

# ── 方案 F：Anthropic ────────────────────────────────
ANTHROPIC_API_KEY=sk-ant-xxx

# ── 方案 G：Kimi（Anthropic 兼容 API）────────────────
ANTHROPIC_AUTH_TOKEN=your-kimi-token
```

</details>

### 3. 运行分析

根据你选择的供应商修改 config：

```python
from alphamind.graph.trading_graph import AlphaMindGraph

# ── MiniMax 示例（推荐）─────────────────────────────
config = {
    "llm_provider": "minimax",
    "deep_think_llm": "MiniMax-M2.7",
    "quick_think_llm": "MiniMax-M2.7-highspeed",
    "output_language": "Chinese",
}

# ── DeepSeek 示例 ───────────────────────────────────
# config = {
#     "llm_provider": "deepseek",
#     "deep_think_llm": "deepseek-chat",
#     "quick_think_llm": "deepseek-chat",
#     "output_language": "Chinese",
# }

# ── Anthropic + Kimi 示例 ───────────────────────────
# config = {
#     "llm_provider": "anthropic",
#     "deep_think_llm": "claude-sonnet-4-6",
#     "quick_think_llm": "claude-sonnet-4-6",
#     "backend_url": "https://api.kimi.com/coding/",
#     "output_language": "Chinese",
# }

ta = AlphaMindGraph(debug=True, config=config)
final_state, decision = ta.propagate("688017", "2026-05-12")
print(decision)
```

### 4. CLI 方式

```bash
alphamind            # 交互式 CLI
alphamind --help     # 查看所有选项
```

---

## Web UI

内置 Vite + React 投研工作台（Investment Workbench），覆盖从研究到模拟交易的完整闭环，同样保留 Streamlit 旧入口（`alphamind-web`）作为兼容。

### 启动

```bash
# 方式一：启动 React 工作台（需先启动后端 API）
uvicorn server.main:app --host 127.0.0.1 --port 8000
cd frontend && npm install && npm run dev
# 打开浏览器访问 http://localhost:5173

# 方式二：Streamlit 旧界面（兼容入口）
alphamind-web
```

### 功能模块

- **Deep Research**：输入股票代码 + 日期一键发起深度投研，SSE 实时进度，支持自动化投研（自选股每日定时分析）
- **Reports**：投研报告列表与详情，信号卡片（Buy/Hold/Sell）、7 份分析师报告、多空辩论、风控评估
- **Factor Lab**：因子评价，多因子 IC/分层回测指标一目了然
- **Strategy Lab**：规则策略回测（含 A 股涨跌停买入约束）
- **Paper Trading**：投研决策一键转模拟订单，T+1 撮合、佣金印花税仿真
- **Orders & Positions**：委托、持仓、净值曲线与止损告警
- **Review & Analytics**：结算复盘，相对沪深 300 的超额收益归因
- **Agent 助手**：对话式查询报告与页面上下文

### 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshot-deep-research.png" alt="Deep Research：一键发起深度投研，SSE 实时进度"/><br>
      <sub><b>Deep Research</b> · 一键发起多 Agent 深度投研</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshot-paper-trading.png" alt="Paper Trading：T+1 模拟交易闭环"/><br>
      <sub><b>Paper Trading</b> · 决策一键转订单，T+1 撮合仿真</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshot-factor-lab.png" alt="Factor Lab：因子 IC / 分层回测"/><br>
      <sub><b>Factor Lab</b> · 因子 IC / 分层 / 多空检验</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshot-review-analytics.png" alt="Review & Analytics：结算复盘与超额归因"/><br>
      <sub><b>Review &amp; Analytics</b> · 结算复盘，相对沪深 300 归因</sub>
    </td>
  </tr>
</table>

---

## 配置说明

所有配置通过 `config` 字典传入：

<details>
<summary><b>完整配置选项（点击展开）</b></summary>

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `llm_provider` | `"minimax"` | LLM 提供商：`minimax` / `deepseek` / `qwen` / `glm` / `openai` / `anthropic` / `google` / `xai` / `ollama` |
| `deep_think_llm` | `"MiniMax-M2.7"` | Research Manager + Portfolio Manager 用的模型 |
| `quick_think_llm` | `"MiniMax-M2.7-highspeed"` | 所有 Analyst / Researcher / Trader 用的模型 |
| `backend_url` | `None` | 自定义 API 端点（Kimi、deepseek 等兼容 API） |
| `output_language` | `"Chinese"` | 报告输出语言（内部辩论始终英文） |
| `max_debate_rounds` | `1` | Bull vs Bear 辩论轮数 |
| `max_risk_discuss_rounds` | `1` | 风险三方辩论轮数 |
| `data_vendors` | 全部 `"a_stock"` | 数据供应商路由 |
| `checkpoint_enabled` | `False` | 启用 SQLite 断点续跑 |
| `memory_log_max_entries` | `None` | 交易记忆最大条目数 |

</details>

---

## 项目结构

<details>
<summary><b>目录结构（点击展开）</b></summary>

```
AlphaMind/
├── alphamind/
│   ├── agents/
│   │   ├── analysts/          # 7 个分析师
│   │   │   ├── market_analyst.py
│   │   │   ├── social_media_analyst.py
│   │   │   ├── news_analyst.py
│   │   │   ├── fundamentals_analyst.py
│   │   │   ├── policy_analyst.py        # A 股特化
│   │   │   ├── hot_money_tracker.py     # A 股特化
│   │   │   └── lockup_watcher.py        # A 股特化
│   │   ├── researchers/       # Bull / Bear 研究员
│   │   ├── risk_mgmt/         # 激进 / 保守 / 中立 辩手
│   │   ├── managers/          # Research Manager + Portfolio Manager
│   │   ├── trader/            # Trader（A 股交易约束）
│   │   └── utils/             # 状态定义、工具函数
│   ├── dataflows/
│   │   ├── a_stock.py         # A 股数据 vendor（直连 HTTP API，零第三方库）
│   │   ├── interface.py       # 数据接口抽象层
│   │   └── ...
│   └── graph/
│       ├── trading_graph.py   # 主入口：AlphaMindGraph
│       ├── setup.py           # LangGraph 拓扑定义
│       ├── propagation.py     # 状态初始化与传播
│       ├── reflection.py      # 交易反思（CSI 300 基准）
│       └── conditional_logic.py
├── server/                    # FastAPI 服务层（SSE / 模拟交易闭环 / 调度）
├── frontend/                  # Vite + React 投研工作台
├── web/                       # Streamlit 旧入口（兼容保留）
├── scripts/
│   ├── smoke_structured_output.py
│   └── manual/                # 手工诊断脚本
├── docs/
│   ├── frontend-migration.md  # 前端替换规划
│   └── legacy/                # 旧 fork 开发记录归档
├── CHANGES_FROM_UPSTREAM.md   # 与上游的完整改动记录
├── NOTICE                     # Apache 2.0 归属声明
├── LICENSE                    # Apache 2.0 许可证
└── pyproject.toml             # 包定义与依赖
```

</details>

---

## 致谢

本项目基于 [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents) 开源项目进行 A 股特化改造。感谢原作者的出色工作和 Apache 2.0 开源精神。

**原始论文**：[TradingAgents: Multi-Agents LLM Financial Trading Framework](https://arxiv.org/abs/2412.20138)

---

## 许可证

[Apache License 2.0](./LICENSE)

本项目是 TauricResearch/TradingAgents 的 fork，继承 Apache 2.0 许可证。详见 [NOTICE](./NOTICE)。

> 想要什么功能？欢迎开 [Issue](https://github.com/hcygit1/AlphaMind/issues) 提需求。

---

## 免责声明

> **本项目仅供学习研究与技术演示，不构成任何投资建议。**
>
> - 本系统产出的所有分析报告和交易信号均由 AI 自动生成，可能存在错误或偏差
> - 投资决策请咨询持有中国证监会颁发资质的专业机构
> - 作者不对使用本工具产生的任何投资损失承担责任
> - 股市有风险，投资需谨慎
