#!/usr/bin/env python3
"""메타 뮤즈용 중계 클라이언트.

뮤즈는 이 스크립트로만 비서실에 말을 건다.
- 공용 키는 환경변수 RELAY_SHARED_KEY에서만 읽는다. 인자·파일·로그에 남기지 않는다.
- 서버 주소는 환경변수 RELAY_BASE_URL 또는 --base-url.

사용 예
    export RELAY_BASE_URL="https://ai-office-relay.onrender.com"
    export RELAY_SHARED_KEY="(금고에서 주입)"        # 값은 직접 쓰지 않는다
    python3 muse_relay.py signal
    python3 muse_relay.py pending --source web
    python3 muse_relay.py reply --id m_ab12cd34ef56 --text "기획안 초안입니다…"
    python3 muse_relay.py feed --limit 20
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_BASE = ""


def base_url(cli_value: str | None) -> str:
    base = cli_value or os.environ.get("RELAY_BASE_URL") or DEFAULT_BASE
    if not base:
        raise SystemExit("RELAY_BASE_URL 환경변수나 --base-url 로 서버 주소를 정해 주세요.")
    return base.rstrip("/")


def shared_key() -> str:
    key = os.environ.get("RELAY_SHARED_KEY", "")
    if not key:
        raise SystemExit("RELAY_SHARED_KEY 환경변수가 비어 있습니다. 금고에서 주입해 주세요.")
    return key


def call(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = None
    headers = {"X-API-Key": shared_key(), "Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        if exc.code == 429:
            retry_after = exc.headers.get("Retry-After", "60")
            print(
                json.dumps(
                    {"ok": False, "code": 429, "retry_after": retry_after, "detail": detail},
                    ensure_ascii=False,
                ),
                file=sys.stderr,
            )
            raise SystemExit(3)
        print(
            json.dumps({"ok": False, "code": exc.code, "detail": detail}, ensure_ascii=False),
            file=sys.stderr,
        )
        raise SystemExit(2)
    except urllib.error.URLError as exc:
        print(json.dumps({"ok": False, "code": "network", "detail": str(exc.reason)}), file=sys.stderr)
        raise SystemExit(2)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AI 비서실 중계 클라이언트(메타 뮤즈)")
    parser.add_argument("--base-url", default=None, help="중계 서버 주소 (기본: RELAY_BASE_URL)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("signal", help="대기 중인 지시가 있는지 확인")

    pending = sub.add_parser("pending", help="대기 중인 항목 목록")
    pending.add_argument("--source", choices=["web", "agent-room", "pickle"], default=None)
    pending.add_argument("--limit", type=int, default=20)

    reply = sub.add_parser("reply", help="한 항목에 답변 달기")
    reply.add_argument("--id", required=True)
    reply.add_argument("--text", required=True)

    feed = sub.add_parser("feed", help="전체 대화 읽기(읽기 전용)")
    feed.add_argument("--limit", type=int, default=100)
    feed.add_argument("--since", default=None)

    args = parser.parse_args(argv)
    base = base_url(args.base_url)

    if args.command == "signal":
        result = call(base, "GET", "/api/muse-chat/signal")
    elif args.command == "pending":
        path = f"/api/muse-chat/pending?limit={max(1, min(args.limit, 100))}"
        if args.source:
            path += f"&source={args.source}"
        result = call(base, "GET", path)
    elif args.command == "reply":
        result = call(
            base, "POST", "/api/muse-chat/reply", {"id": args.id, "reply": args.text}
        )
    else:
        path = f"/api/agent-chat/feed?limit={max(1, min(args.limit, 100))}"
        if args.since:
            path += f"&since={args.since}"
        result = call(base, "GET", path)

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
