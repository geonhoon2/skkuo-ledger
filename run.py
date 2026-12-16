"""
run.py - SKKUO 회계 장부 원클릭 실행 런처

FastAPI 백엔드와 빌드된 React + Meta Astryx 웹 UI를 단일 포트(기본 8000)로 실행한다.
사용법:
    python run.py
    python run.py --port 8080 --no-browser
"""

from __future__ import annotations

import argparse
import threading
import time
import webbrowser

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(description="SKKUO 회계 장부 웹앱 실행")
    parser.add_argument("--host", default="127.0.0.1", help="바인딩 호스트 (기본: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="포트 번호 (기본: 8000)")
    parser.add_argument("--no-browser", action="store_true", help="브라우저 자동 열기 비활성화")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    print(f"\n[SKKUO 회계 장부] 서버 시작: {url}\n")

    if not args.no_browser:
        def _open() -> None:
            time.sleep(1.0)
            webbrowser.open(url)
        threading.Thread(target=_open, daemon=True).start()

    uvicorn.run("api:app", host=args.host, port=args.port, reload=False, log_level="warning")


if __name__ == "__main__":
    main()
