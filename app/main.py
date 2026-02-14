"""
Grok Agent API - 透過 HTTP 使用 xAI Grok 與工具，支援檔案與圖片。
API Key 從環境變數 XAI_API_KEY 讀取。
"""

import base64
import json
import os
import time
from typing import Any

import httpx
from dotenv import load_dotenv
import asyncio

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

try:
    from websockets.asyncio.client import connect as ws_connect
    _ws_headers_kw = "extra_headers"
except ModuleNotFoundError:
    from websockets import connect as ws_connect
    _ws_headers_kw = "additional_headers"

load_dotenv()

XAI_API_KEY = os.getenv("XAI_API_KEY")
XAI_BASE_URL = "https://api.x.ai/v1"
DEFAULT_MODEL = os.getenv("XAI_DEFAULT_MODEL", "grok-4-1-fast-reasoning")
IMAGE_MODEL = "grok-imagine-image"

# 圖片生成工具定義（供模型判斷是否要生成圖片）
GENERATE_IMAGE_TOOL = {
    "type": "function",
    "name": "generate_image",
    "description": "Generate an image from a text prompt, or edit an existing image with a new prompt. Use when the user asks to create, draw, generate, or edit an image (e.g. 畫一張圖、生成圖片、幫我畫、把這張圖改成...).",
    "parameters": {
        "type": "object",
        "properties": {
            "prompt": {"type": "string", "description": "Detailed description of the image to generate or the edit to apply (e.g. style, content, changes)."},
            "image_url": {"type": "string", "description": "Optional. For editing: URL or data URI of the source image (e.g. data:image/jpeg;base64,...). Omit for new image generation."},
            "aspect_ratio": {"type": "string", "enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2", "auto"], "description": "Optional. Image aspect ratio. Default auto."},
            "n": {"type": "integer", "description": "Optional. Number of images to generate (1-10). Default 1."},
        },
        "required": ["prompt"],
    },
}

# 內建工具類型（與 xAI 文件一致）
BUILTIN_TOOL_TYPES = {"web_search", "x_search", "code_interpreter", "code_execution"}
# Responses API 使用 code_interpreter
TOOL_TYPE_ALIAS = {"code_execution": "code_interpreter"}

# 連續對話快取：session_id -> { "response_id", "updated_at" }，xAI 端可保留約 30 天
SESSION_TTL_SECONDS = 30 * 24 * 3600  # 30 天
_session_store: dict[str, dict[str, Any]] = {}


def _session_get(session_id: str) -> str | None:
    """取得該 session 的上一次 response_id，過期則刪除並回傳 None。"""
    if not session_id or not isinstance(session_id, str):
        return None
    sid = session_id.strip()
    if not sid:
        return None
    now = time.time()
    entry = _session_store.get(sid)
    if not entry:
        return None
    if now - entry.get("updated_at", 0) > SESSION_TTL_SECONDS:
        _session_store.pop(sid, None)
        return None
    return entry.get("response_id")


def _session_set(session_id: str, response_id: str) -> None:
    """儲存該 session 的 response_id。"""
    if not session_id or not response_id or not isinstance(session_id, str):
        return
    sid = session_id.strip()
    if not sid:
        return
    _session_store[sid] = {"response_id": str(response_id), "updated_at": time.time()}


async def _stream_forward_with_session_update(
    byte_stream: Any,
    session_id: str | None,
) -> Any:
    """
    轉發位元組串流，並從 SSE 的 data: 行解析出 id，更新 session 快取（僅更新一次）。
    使串流模式下 session_id 也能在對話結束後正確指向最新 response，避免下次請求「鬼打牆」。
    """
    sid = (session_id or "").strip()
    buffer = ""
    session_updated = False

    async for chunk in byte_stream:
        yield chunk
        if not sid or session_updated:
            continue
        try:
            buffer += chunk.decode("utf-8", errors="replace")
        except Exception:
            continue
        # 依行解析 SSE（data: {...}）
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            line = line.strip()
            if line.startswith("data:"):
                payload = line[5:].strip()
                if not payload or payload == "[DONE]":
                    continue
                try:
                    obj = json.loads(payload)
                    if isinstance(obj, dict):
                        # xAI Responses API 串流格式為 response.created / response.in_progress，id 在 response 內
                        rid = obj.get("id") or (obj.get("response") or {}).get("id")
                        if rid:
                            _session_set(sid, rid)
                            session_updated = True
                            break
                except json.JSONDecodeError:
                    pass
    return

app = FastAPI(
    title="Grok Agent API",
    description="透過 HTTP 呼叫 xAI Grok，支援工具（Web Search、X Search、Code Interpreter）、檔案與圖片。",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 靜態檔（聊天網頁介面）：先依 __file__，再依 cwd 找 app/static
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
if not os.path.isdir(STATIC_DIR):
    STATIC_DIR = os.path.join(os.getcwd(), "app", "static")


@app.get("/")
def chat_page():
    """聊天介面首頁。"""
    index_path = os.path.join(STATIC_DIR, "index.html")
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    return {"message": "請將 static/index.html 放置於 app/static 以使用聊天介面"}


if os.path.isdir(STATIC_DIR):
    from fastapi.staticfiles import StaticFiles
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


def _get_api_key() -> str:
    if not XAI_API_KEY or not XAI_API_KEY.strip():
        raise HTTPException(
            status_code=500,
            detail="未設定 XAI_API_KEY，請在 .env 或環境變數中設定。",
        )
    return XAI_API_KEY.strip()


def _normalize_tools(tools: list[dict]) -> list[dict]:
    """將工具列表轉成 xAI API 格式。"""
    out = []
    for t in tools or []:
        if isinstance(t, str):
            out.append({"type": t})
            continue
        if not isinstance(t, dict):
            continue
        kind = (t.get("type") or "").strip()
        if not kind:
            continue
        # 統一用 code_interpreter 送給 Responses API
        if kind in TOOL_TYPE_ALIAS:
            kind = TOOL_TYPE_ALIAS[kind]
        item = {"type": kind}
        if kind == "web_search" and t.get("filters"):
            item["filters"] = t["filters"]
        if kind == "web_search" and "enable_image_understanding" in t:
            item["enable_image_understanding"] = bool(t["enable_image_understanding"])
        if kind == "function":
            item["name"] = t.get("name", "")
            item["description"] = t.get("description", "")
            item["parameters"] = t.get("parameters") or {"type": "object", "properties": {}}
        if kind == "file_search":
            item["vector_store_ids"] = t.get("vector_store_ids", [])
            if "max_num_results" in t:
                item["max_num_results"] = t["max_num_results"]
        if kind == "mcp":
            item["server_url"] = t.get("server_url", "")
            if t.get("server_label"):
                item["server_label"] = t["server_label"]
            if t.get("allowed_tool_names"):
                item["allowed_tool_names"] = t["allowed_tool_names"]
        out.append(item)
    return out


async def _call_xai_image_generation(
    api_key: str,
    prompt: str,
    image_url: str | None = None,
    aspect_ratio: str = "auto",
    n: int = 1,
) -> list[str]:
    """呼叫 xAI 圖片生成或編輯 API，回傳圖片 URL 列表。"""
    n = max(1, min(10, n))
    async with httpx.AsyncClient(timeout=60.0) as client:
        if image_url:
            body: dict[str, Any] = {
                "model": IMAGE_MODEL,
                "prompt": prompt,
                "image": {"url": image_url, "type": "image_url"},
            }
            url = f"{XAI_BASE_URL}/images/edits"
        else:
            body = {
                "model": IMAGE_MODEL,
                "prompt": prompt,
                "n": n,
            }
            if aspect_ratio and aspect_ratio != "auto":
                body["aspect_ratio"] = aspect_ratio
            url = f"{XAI_BASE_URL}/images/generations"
        resp = await client.post(
            url,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=body,
        )
    if resp.status_code != 200:
        err = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
        msg = err.get("error", {}).get("message", resp.text) if isinstance(err, dict) else resp.text
        raise ValueError(msg or f"HTTP {resp.status_code}")
    data = resp.json()
    urls: list[str] = []
    for item in (data.get("data") or data.get("output") or []):
        if isinstance(item, dict):
            u = item.get("url")
            if u:
                urls.append(str(u))
    return urls


def _build_content_with_files(
    text: str | None,
    files: list[tuple[bytes, str, str]] | None,
) -> list[dict]:
    """
    建構 content 陣列：先圖片/檔案，再文字。
    files: list of (raw_bytes, mime_type, filename).
    """
    content: list[dict] = []
    if files:
        for raw, mime, _ in files:
            if mime.startswith("image/"):
                b64 = base64.standard_b64encode(raw).decode("ascii")
                data_uri = f"data:{mime};base64,{b64}"
                content.append({
                    "type": "input_image",
                    "image_url": data_uri,
                    "detail": "high",
                })
            # 非圖片可依 xAI 未來支援再擴充
    if text and text.strip():
        content.append({"type": "input_text", "text": text.strip()})
    if not content:
        content.append({"type": "input_text", "text": ""})
    return content


@app.get("/health")
def health():
    """健康檢查。"""
    return {"status": "ok", "xai_configured": bool(XAI_API_KEY and XAI_API_KEY.strip())}


XAI_WS_URL = "wss://api.x.ai/v1/realtime"


@app.websocket("/ws/voice")
async def voice_websocket(websocket: WebSocket):
    """
    語音代理：瀏覽器連到此 WebSocket，後端轉發至 xAI Realtime API。
    API Key 僅在後端使用，不暴露給前端。
    """
    await websocket.accept()
    try:
        api_key = _get_api_key()
    except HTTPException:
        try:
            await websocket.send_text(
                json.dumps({"type": "error", "message": "未設定 XAI_API_KEY"})
            )
        except Exception:
            pass
        await websocket.close(code=1011)
        return

    xai_ws_ref: list[Any] = []
    connected = asyncio.Event()

    async def forward_xai_to_client():
        try:
            async with ws_connect(
                XAI_WS_URL,
                **{_ws_headers_kw: {"Authorization": f"Bearer {api_key}"}},
                close_timeout=2,
                open_timeout=15,
            ) as xai_ws_inner:
                xai_ws_ref.append(xai_ws_inner)
                connected.set()
                while True:
                    msg = await xai_ws_inner.recv()
                    if isinstance(msg, bytes):
                        await websocket.send_bytes(msg)
                    else:
                        await websocket.send_text(msg)
        except Exception as e:
            err_msg = str(e)
            if "403" in err_msg or "Forbidden" in err_msg:
                err_msg = (
                    "xAI 回傳 403：請確認 API Key 有效，且 Voice API 已開放（目前僅 us-east-1 區域）。"
                )
            try:
                await websocket.send_text(json.dumps({"type": "error", "message": err_msg}))
            except Exception:
                pass
        finally:
            xai_ws_ref.clear()
            connected.clear()

    async def forward_client_to_xai():
        await asyncio.wait_for(connected.wait(), timeout=20.0)
        ws = xai_ws_ref[0] if xai_ws_ref else None
        try:
            while ws and ws.open:
                data = await websocket.receive_text()
                if xai_ws_ref and xai_ws_ref[0].open:
                    await xai_ws_ref[0].send(data)
        except WebSocketDisconnect:
            pass
        except asyncio.TimeoutError:
            pass
        except Exception:
            pass

    try:
        await asyncio.gather(forward_xai_to_client(), forward_client_to_xai())
    except Exception:
        pass
    try:
        await websocket.close()
    except Exception:
        pass


@app.post("/v1/files")
async def upload_file(file: UploadFile = File(...)):
    """
    上傳檔案至 xAI（用於聊天附檔）。回傳含 id 的 JSON，前端可將 file_id 放入 input content 的 input_file。
    """
    api_key = _get_api_key()
    content = await file.read()
    if not content:
        fn = getattr(file, "filename", None) or "檔案"
        raise HTTPException(status_code=400, detail=f"檔案為空（{fn}），請重新選擇有內容的檔案。")
    # xAI: POST /v1/files, multipart: file=..., purpose=assistants
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            f"{XAI_BASE_URL}/files",
            headers={"Authorization": f"Bearer {api_key}"},
            files={"file": (file.filename or "file", content, file.content_type or "application/octet-stream")},
            data={"purpose": "assistants"},
        )
    if resp.status_code != 200:
        try:
            err = resp.json()
            detail = err.get("error", {}).get("message", resp.text) or resp.text
        except Exception:
            detail = resp.text
        raise HTTPException(status_code=resp.status_code, detail=detail)
    return resp.json()


@app.post("/v1/responses")
async def create_responses(
    model: str = Form(None),
    input_raw: str = Form(..., description="JSON 字串：訊息陣列 [{\"role\":\"user\",\"content\":\"...\"}]"),
    tools_raw: str = Form(None, description="JSON 字串：工具陣列，例如 [{\"type\":\"web_search\"}]"),
    stream: bool = Form(False),
    max_turns: int = Form(None),
    session_id: str = Form(None, description="選填：連續對話用，會快取上一次 response_id"),
    previous_response_id: str = Form(None, description="選填：延續該次回應的對話"),
    system_prompt: str = Form(None, description="選填：系統提示詞，僅在無 previous_response_id 時套用"),
    files: list[UploadFile] = File(default=[]),
):
    """
    使用表單 + 可選檔案上傳呼叫 xAI Responses API（支援工具、圖片）。
    - input_raw: 必填。延續對話時可只送新的一則 user 訊息。
    - session_id: 選填，同 session 會快取上下文，下次只需送新訊息。
    - previous_response_id: 選填，指定上一次回應 ID 以延續對話。
    """
    api_key = _get_api_key()
    try:
        input_messages = json.loads(input_raw)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"input 必須為合法 JSON: {e}")

    tools_list = None
    if tools_raw and tools_raw.strip():
        try:
            tools_list = json.loads(tools_raw)
        except json.JSONDecodeError as e:
            raise HTTPException(status_code=400, detail=f"tools 必須為合法 JSON: {e}")

    # 若有上傳檔案，轉成 base64 並改寫最後一則 user 訊息
    if files and len(files) > 0:
        file_data: list[tuple[bytes, str, str]] = []
        for f in files:
            raw = await f.read()
            mime = f.content_type or "application/octet-stream"
            file_data.append((raw, mime, f.filename or ""))
        # 找最後一則 user 訊息
        last_user_idx = None
        for i in range(len(input_messages) - 1, -1, -1):
            if input_messages[i].get("role") == "user":
                last_user_idx = i
                break
        if last_user_idx is not None:
            msg = input_messages[last_user_idx]
            raw_content = msg.get("content")
            if isinstance(raw_content, str):
                new_content = _build_content_with_files(raw_content, file_data)
            elif isinstance(raw_content, list):
                # 已有 content 陣列：插入圖片、保留 input_file、保留 input_text
                image_items = [x for x in _build_content_with_files(None, file_data) if x.get("type") == "input_image"]
                file_items = [c for c in raw_content if c.get("type") == "input_file"]
                text_parts = [c.get("text", "") for c in raw_content if c.get("type") == "input_text"]
                text = " ".join(text_parts).strip() if text_parts else ""
                new_content = image_items + file_items
                new_content.append({"type": "input_text", "text": text or ""})
            else:
                new_content = _build_content_with_files(None, file_data)
            input_messages[last_user_idx] = {**msg, "content": new_content}

    body: dict[str, Any] = {
        "model": (model or DEFAULT_MODEL).strip(),
        "input": input_messages,
    }
    if tools_list is not None:
        body["tools"] = _normalize_tools(tools_list)
    if max_turns is not None and max_turns > 0:
        body["max_turns"] = max_turns
    # 連續對話：優先使用 previous_response_id，否則用 session 快取
    prev_id = (previous_response_id or "").strip() or _session_get(session_id or "")
    if prev_id:
        body["previous_response_id"] = prev_id
    # 系統提示詞：僅在「新對話」（無 previous_response_id）時預先插入一則 system 訊息
    sys_prompt = (system_prompt or "").strip()
    if sys_prompt and not prev_id:
        body["input"] = [{"role": "system", "content": sys_prompt}] + list(body["input"])
    if stream:
        body["stream"] = True

    if stream:
        async def stream_chunks():
            async with httpx.AsyncClient(timeout=120.0) as client:
                async with client.stream(
                    "POST",
                    f"{XAI_BASE_URL}/responses",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=body,
                ) as resp:
                    if resp.status_code != 200:
                        body_err = await resp.aread()
                        try:
                            err = json.loads(body_err)
                            detail = err.get("error", {}).get("message", body_err.decode()) or body_err.decode()
                        except Exception:
                            detail = body_err.decode()
                        raise HTTPException(status_code=resp.status_code, detail=detail)
                    async for chunk in _stream_forward_with_session_update(resp.aiter_bytes(), session_id):
                        yield chunk

        return StreamingResponse(
            stream_chunks(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            f"{XAI_BASE_URL}/responses",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=body,
        )

    if resp.status_code != 200:
        try:
            err = resp.json()
            detail = err.get("error", {}).get("message", resp.text) or resp.text
        except Exception:
            detail = resp.text
        raise HTTPException(status_code=resp.status_code, detail=detail)
    data = resp.json()
    # 連續對話快取：非串流且提供 session_id 時，儲存本次 response_id
    if session_id and (sid := (session_id or "").strip()):
        rid = data.get("id") if isinstance(data, dict) else None
        if rid:
            _session_set(sid, rid)
    return data


async def _run_response_with_image_tool_loop(
    client: httpx.AsyncClient,
    api_key: str,
    payload: dict[str, Any],
    session_id: str,
) -> dict[str, Any]:
    """發送一次 responses 請求並處理 generate_image 工具迴圈，回傳最終 response 與 generated_images。"""
    resp = await client.post(
        f"{XAI_BASE_URL}/responses",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=payload,
    )
    if resp.status_code != 200:
        try:
            err = resp.json()
            detail = err.get("error", {}).get("message", resp.text) or resp.text
        except Exception:
            detail = resp.text
        raise HTTPException(status_code=resp.status_code, detail=detail)
    data = resp.json()
    generated_images: list[str] = []
    max_tool_rounds = 30
    for _ in range(max_tool_rounds):
        output = data.get("output") if isinstance(data, dict) else []
        if not isinstance(output, list):
            break
        fc_items = [
            x for x in output
            if isinstance(x, dict)
            and x.get("type") == "function_call"
            and (x.get("name") or "").strip() == "generate_image"
        ]
        if not fc_items:
            break
        tool_contents: list[dict[str, Any]] = []
        for fc in fc_items:
            call_id = fc.get("call_id") or fc.get("id") or ""
            args_raw = fc.get("arguments") or "{}"
            try:
                args = json.loads(args_raw) if isinstance(args_raw, str) else (args_raw or {})
            except json.JSONDecodeError:
                args = {}
            if not isinstance(args, dict):
                args = {}
            prompt = (args.get("prompt") or "").strip()
            if not prompt:
                tool_contents.append({
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps({"error": "missing prompt"}),
                })
                continue
            try:
                urls = await _call_xai_image_generation(
                    api_key,
                    prompt,
                    image_url=args.get("image_url") or None,
                    aspect_ratio=str(args.get("aspect_ratio") or "auto"),
                    n=int(args.get("n") or 1),
                )
                generated_images.extend(urls)
                tool_contents.append({
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps({"urls": urls}),
                })
            except Exception as e:
                tool_contents.append({
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps({"error": str(e)}),
                })
        if not tool_contents:
            break
        # xAI API 的 input 為 ModelInput 陣列：延續時直接送 function_call_output 物件，不可用 role: "tool" 包裝
        next_input = tool_contents
        payload["previous_response_id"] = (data.get("id") or "").strip()
        payload["input"] = next_input
        resp = await client.post(
            f"{XAI_BASE_URL}/responses",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
        if resp.status_code != 200:
            try:
                err = resp.json()
                detail = err.get("error", {}).get("message", resp.text) or resp.text
            except Exception:
                detail = resp.text
            raise HTTPException(status_code=resp.status_code, detail=detail)
        data = resp.json()

    if session_id and (sid := (session_id or "").strip()):
        rid = data.get("id") if isinstance(data, dict) else None
        if rid:
            _session_set(sid, rid)
    result = dict(data) if isinstance(data, dict) else {}
    if generated_images:
        result["generated_images"] = generated_images
    return result


@app.post("/v1/responses/json")
async def create_responses_json(request: Request):
    """
    純 JSON 請求（無檔案上傳）。適合從前端或腳本直接送 input/tools。
    Body 範例:
    {
      "model": "grok-4-1-fast-reasoning",
      "input": [{"role": "user", "content": "What is xAI?"}],
      "tools": [{"type": "web_search"}, {"type": "x_search"}, {"type": "code_interpreter"}],
      "stream": false,
      "max_turns": 5
    }
    content 可為字串或陣列（含 input_text / input_image）。input_image 的 image_url 可為 URL 或 data:image/...;base64,...
    連續對話快取：傳 session_id 會自動帶入上次的 response_id；或傳 previous_response_id 指定。延續時 input 只需送「新的一則」user 訊息。
    """
    try:
        raw = await request.body()
        body = json.loads(raw.decode("utf-8")) if raw else None
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"無效的 JSON: {e}")
    except UnicodeDecodeError as e:
        raise HTTPException(status_code=400, detail=f"body 編碼錯誤（請使用 UTF-8）: {e}")

    if body is None or not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="body 必須為 JSON 物件，且不可為空")

    api_key = _get_api_key()
    model = (body.get("model") or DEFAULT_MODEL).strip()
    input_messages = body.get("input")
    if input_messages is None:
        raise HTTPException(status_code=400, detail="缺少 input 欄位（訊息陣列）")
    if not isinstance(input_messages, list):
        raise HTTPException(status_code=400, detail=f"input 必須為陣列，目前為 {type(input_messages).__name__}")
    if len(input_messages) == 0:
        raise HTTPException(status_code=400, detail="input 不可為空陣列")

    payload: dict[str, Any] = {
        "model": model,
        "input": input_messages,
    }
    if "tools" in body and body["tools"] is not None:
        payload["tools"] = _normalize_tools(body["tools"])
    else:
        payload["tools"] = []
    # 確保圖片生成工具存在，供模型判斷是否要生成圖片
    if not any(
        (t.get("name") == "generate_image" if isinstance(t, dict) else False)
        for t in payload["tools"]
    ):
        payload["tools"] = list(payload["tools"]) + [GENERATE_IMAGE_TOOL]
    if body.get("max_turns") is not None:
        payload["max_turns"] = body["max_turns"]
    session_id = body.get("session_id") or ""
    previous_response_id = (body.get("previous_response_id") or "").strip()
    prev_id = previous_response_id or _session_get(session_id)
    if prev_id:
        payload["previous_response_id"] = prev_id
    stream = bool(body.get("stream", False))
    payload["stream"] = stream
    # 系統提示詞：僅在「新對話」時預先插入一則 system 訊息
    sys_prompt = (body.get("system_prompt") or "").strip()
    if sys_prompt and not prev_id:
        payload["input"] = [{"role": "system", "content": sys_prompt}] + list(payload["input"])

    has_image_tool = any(
        isinstance(t, dict) and (t.get("name") or "").strip() == "generate_image"
        for t in payload["tools"]
    )

    # 串流 + 含圖片工具時：改為非串流執行並跑工具迴圈，再以單一 SSE 事件回傳，否則無法生成圖片
    if stream and has_image_tool:
        payload["stream"] = False

        async def stream_single_response():
            async with httpx.AsyncClient(timeout=120.0) as client:
                result = await _run_response_with_image_tool_loop(
                    client, api_key, payload, session_id
                )
            event = {"response": result, "generated_images": result.get("generated_images") or []}
            yield f"data: {json.dumps(event)}\n\n".encode("utf-8")
            yield b"data: [DONE]\n\n"

        return StreamingResponse(
            stream_single_response(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    if stream:
        async def stream_chunks_json():
            async with httpx.AsyncClient(timeout=120.0) as client:
                async with client.stream(
                    "POST",
                    f"{XAI_BASE_URL}/responses",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                ) as resp:
                    if resp.status_code != 200:
                        body_err = await resp.aread()
                        try:
                            err = json.loads(body_err)
                            detail = err.get("error", {}).get("message", body_err.decode()) or body_err.decode()
                        except Exception:
                            detail = body_err.decode()
                        raise HTTPException(status_code=resp.status_code, detail=detail)
                    async for chunk in _stream_forward_with_session_update(resp.aiter_bytes(), session_id):
                        yield chunk

        return StreamingResponse(
            stream_chunks_json(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async with httpx.AsyncClient(timeout=120.0) as client:
        return await _run_response_with_image_tool_loop(client, api_key, payload, session_id)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
