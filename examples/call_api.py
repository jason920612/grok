"""
範例：以 HTTP 請求呼叫本機 Grok Agent API（含工具、可選圖片）。
請先設定 .env 的 XAI_API_KEY，並啟動服務：uvicorn app.main:app --port 8000
"""

import json
import os

import httpx

BASE = os.getenv("API_BASE", "http://localhost:8000")


def chat_with_tools(text: str, stream: bool = False):
    """純文字 + 內建工具（web_search, x_search, code_interpreter）。"""
    payload = {
        "model": "grok-4-1-fast-reasoning",
        "input": [{"role": "user", "content": text}],
        "tools": [
            {"type": "web_search"},
            {"type": "x_search"},
            {"type": "code_interpreter"},
        ],
        "stream": stream,
    }
    if stream:
        with httpx.Client(timeout=120.0) as client:
            with client.stream("POST", f"{BASE}/v1/responses/json", json=payload) as r:
                r.raise_for_status()
                for line in r.iter_lines():
                    if line:
                        print(line)
    else:
        with httpx.Client(timeout=120.0) as client:
            r = client.post(f"{BASE}/v1/responses/json", json=payload)
        r.raise_for_status()
        print(json.dumps(r.json(), ensure_ascii=False, indent=2))


def chat_with_image_url(image_url: str, question: str):
    """帶圖片 URL 的請求。"""
    with httpx.Client(timeout=120.0) as client:
        r = client.post(
            f"{BASE}/v1/responses/json",
            json={
                "model": "grok-4-1-fast-reasoning",
                "input": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_image", "image_url": image_url, "detail": "high"},
                            {"type": "input_text", "text": question},
                        ],
                    }
                ],
                "tools": [{"type": "web_search"}],
                "stream": False,
            },
        )
    r.raise_for_status()
    print(json.dumps(r.json(), ensure_ascii=False, indent=2))


def chat_with_uploaded_image(image_path: str, question: str):
    """上傳本地圖片檔 + 表單。"""
    with open(image_path, "rb") as f:
        file_content = f.read()
    with httpx.Client(timeout=120.0) as client:
        r = client.post(
            f"{BASE}/v1/responses",
            data={
                "input_raw": json.dumps([{"role": "user", "content": question}]),
                "tools_raw": json.dumps([{"type": "web_search"}]),
                "stream": "false",
            },
            files=[("files", (os.path.basename(image_path), file_content, "image/png"))],
        )
    r.raise_for_status()
    print(json.dumps(r.json(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    # 僅文字 + 工具
    print("--- 純文字 + 工具 ---")
    chat_with_tools("xAI 官網首頁的網址是什麼？", stream=False)

    # 若你有圖片 URL，可取消註解：
    # print("\n--- 圖片 URL + 問題 ---")
    # chat_with_image_url("https://example.com/sample.png", "描述這張圖")

    # 若你有本地圖片，可取消註解：
    # print("\n--- 上傳本地圖片 ---")
    # chat_with_uploaded_image("path/to/your/image.png", "描述這張圖片")
