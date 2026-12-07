#!/usr/bin/env python3
"""One-time official browser OAuth login for WorkBuddy ACP."""

from __future__ import annotations

import argparse
import json
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from alphamind.llm_clients.acp_client import authenticate_workbuddy_acp


def main() -> None:
    parser = argparse.ArgumentParser(description="完成 WorkBuddy ACP 首次浏览器 OAuth 登录授权")
    parser.add_argument(
        "--method",
        default="internal",
        choices=["internal", "iOA", "external", "selfhosted"],
        help="登录方式：internal=国内版(微信/官网，默认), iOA=内网iOA, external=海外版(Google/GitHub), selfhosted=私有化部署",
    )
    parser.add_argument("--timeout", type=float, default=300.0, help="等待浏览器确认的超时秒数（默认 300s）")
    args = parser.parse_args()

    print(f"正在发起 WorkBuddy ACP 授权登录 (method={args.method})...", flush=True)

    def _handle_url(url: str) -> None:
        print(f"\n如果浏览器未自动打开，请手动复制以下链接到已登录 WorkBuddy 的浏览器中打开并确认：\n{url}\n", flush=True)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    res = authenticate_workbuddy_acp(
        method_id=args.method,
        timeout=args.timeout,
        on_auth_url=_handle_url,
    )
    meta = (res.get("result") or {}).get("_meta") or {}
    userinfo = meta.get("codebuddy.ai/userinfo") or {}
    nickname = userinfo.get("userNickname") or userinfo.get("userName") or "已授权用户"
    print(f"登录成功！当前绑定账号：{nickname}", flush=True)
    if userinfo:
        print(json.dumps(userinfo, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
