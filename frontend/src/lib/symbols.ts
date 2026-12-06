// 股票代码 → 中文简称解析：优先读取后端 /api/market/symbols 成分股表，
// 并内置常见 A 股核心标的兜底，避免未同步行情库时满屏纯数字代码。

import { useEffect, useState } from "react";
import { getMarketSymbols, type StockMetaItem } from "../api/client";

const FALLBACK_NAMES: Record<string, string> = {
  "600519": "贵州茅台",
  "300750": "宁德时代",
  "600036": "招商银行",
  "601318": "中国平安",
  "002594": "比亚迪",
  "000858": "五粮液",
  "600900": "长江电力",
  "601899": "紫金矿业",
  "000333": "美的集团",
  "600276": "恒瑞医药",
  "601012": "隆基绿能",
  "300059": "东方财富",
  "600030": "中信证券",
  "601166": "兴业银行",
  "600887": "伊利股份",
  "002415": "海康威视",
  "600309": "万华化学",
  "603259": "药明康德",
  "000651": "格力电器",
  "601398": "工商银行",
  "601288": "农业银行",
  "601988": "中国银行",
  "601939": "建设银行",
  "600863": "内蒙华电",
  "601888": "中国中免",
  "002475": "立讯精密",
  "300760": "迈瑞医疗",
  "688981": "中芯国际",
  "601088": "中国神华",
  "600028": "中国石化",
  "601857": "中国石油",
  "000001": "平安银行",
  "000002": "万科A"
};

let cachedMap: Record<string, string> | null = null;
let loadPromise: Promise<Record<string, string>> | null = null;

function normalizeCode(raw: string): string {
  return raw.trim().replace(/\.(SH|SZ|BJ)$/i, "").replace(/^(sh|sz|bj)/i, "");
}

function fetchSymbolMapOnce(): Promise<Record<string, string>> {
  if (cachedMap) {
    return Promise.resolve(cachedMap);
  }
  if (!loadPromise) {
    loadPromise = getMarketSymbols()
      .then((items: StockMetaItem[]) => {
        const merged: Record<string, string> = { ...FALLBACK_NAMES };
        for (const item of items) {
          if (item.symbol && item.name) {
            merged[normalizeCode(item.symbol)] = item.name;
            merged[item.symbol] = item.name;
          }
        }
        cachedMap = merged;
        return merged;
      })
      .catch(() => {
        loadPromise = null;
        return FALLBACK_NAMES;
      });
  }
  return loadPromise;
}

export function resolveSymbolName(
  code: string | null | undefined,
  symbolMap: Record<string, string> = cachedMap ?? FALLBACK_NAMES
): string {
  if (!code) return "";
  return symbolMap[code] ?? symbolMap[normalizeCode(code)] ?? "";
}

export function formatTickerWithName(
  code: string | null | undefined,
  symbolMap?: Record<string, string>
): string {
  if (!code) return "—";
  const name = resolveSymbolName(code, symbolMap);
  return name && name !== code ? `${code} ${name}` : code;
}

export function useSymbolMap(): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>(() => cachedMap ?? FALLBACK_NAMES);

  useEffect(() => {
    let mounted = true;
    void fetchSymbolMapOnce().then((loaded) => {
      if (mounted) {
        setMap(loaded);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  return map;
}
