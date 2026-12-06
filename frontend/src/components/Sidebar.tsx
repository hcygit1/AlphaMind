import { useEffect, useRef } from "react";
import {
  BarChart3,
  Bot,
  ClipboardList,
  FileText,
  FlaskConical,
  LineChart,
  Settings,
  WalletCards
} from "lucide-react";
import type { RouteKey } from "../App";

const logoIconUrl = new URL("../assets/alphamind-logo-icon.png", import.meta.url).href;

type NavItem = {
  label: string;
  route: RouteKey;
  icon: JSX.Element;
};

type NavGroup = {
  heading: string;
  items: NavItem[];
};

const navGroups: NavGroup[] = [
  {
    heading: "投研分析",
    items: [
      { label: "深度投研", route: "deep-research", icon: <Bot size={17} aria-hidden="true" /> },
      { label: "投研报告", route: "reports", icon: <FileText size={17} aria-hidden="true" /> }
    ]
  },
  {
    heading: "量化实验",
    items: [
      { label: "因子实验室", route: "factor-lab", icon: <FlaskConical size={17} aria-hidden="true" /> },
      { label: "策略回测", route: "strategy-lab", icon: <LineChart size={17} aria-hidden="true" /> }
    ]
  },
  {
    heading: "交易与复盘",
    items: [
      { label: "模拟交易", route: "paper-trading", icon: <WalletCards size={17} aria-hidden="true" /> },
      { label: "订单与持仓", route: "orders-positions", icon: <ClipboardList size={17} aria-hidden="true" /> },
      { label: "交易复盘", route: "review-analytics", icon: <BarChart3 size={17} aria-hidden="true" /> }
    ]
  },
  {
    heading: "系统",
    items: [{ label: "系统设置", route: "settings", icon: <Settings size={17} aria-hidden="true" /> }]
  }
];

export function Sidebar({
  route,
  onRouteChange
}: {
  route: RouteKey;
  onRouteChange: (route: RouteKey) => void;
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [route]);

  return (
    <aside className="sidebar">
      <div className="brand">
        <img className="brand-icon" src={logoIconUrl} alt="" aria-hidden="true" />
        <div className="brand-copy">
          <strong>AlphaMind</strong>
          <span>智能投研工作台</span>
        </div>
      </div>
      <nav className="nav-groups" aria-label="工作台导航">
        {navGroups.map((group) => (
          <div className="nav-group" key={group.heading}>
            <span className="nav-group-label">{group.heading}</span>
            <div className="nav-list">
              {group.items.map((item) => (
                <button
                  key={item.route}
                  ref={item.route === route ? activeRef : null}
                  className={"nav-item " + (item.route === route ? "active" : "")}
                  onClick={() => onRouteChange(item.route)}
                  aria-current={item.route === route ? "page" : undefined}
                  type="button"
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
