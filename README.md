# Grok Agent API

透過 HTTP 直接呼叫 xAI Grok，支援**工具**（Web Search、X Search、Code Interpreter）、**檔案與圖片**，以及**連續請求的上下文快取**。API Key 使用環境變數儲存。

## 環境設定

1. 複製 `env.example` 為 `.env`，並填入你的 xAI API Key：

```bash
cp env.example .env
# 編輯 .env，設定 XAI_API_KEY=你的金鑰
```

2. 安裝依賴：

```bash
pip install -r requirements.txt
```

3. 啟動服務：

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

或：

```bash
python -m app.main
```

- 健康檢查：<http://localhost:8000/health>
- API 文件：<http://localhost:8000/docs>
- **聊天介面**：<http://localhost:8000/>（左側對話列表、中間聊天、右側設定；可附加圖片與檔案；點 🎤 可開啟語音對話）

## API 端點

### 1. `POST /v1/responses/json`（純 JSON，無檔案）

適合一般對話與工具呼叫，可帶圖片 URL 或 base64。

**Request Body 範例：**

```json
{
  "model": "grok-4-1-fast-reasoning",
  "input": [
    { "role": "user", "content": "xAI 最新消息有哪些？" }
  ],
  "tools": [
    { "type": "web_search" },
    { "type": "x_search" },
    { "type": "code_interpreter" }
  ],
  "stream": false,
  "max_turns": 5,
  "session_id": "my-chat-1",
  "previous_response_id": null
}
```

- **session_id**（選填）：同一 session 會快取上一次的 `response_id`，下次請求只需送**新的一則** user 訊息，即可延續對話。
- **previous_response_id**（選填）：若已知上一次回應的 ID，可直接傳入以延續對話（與 `session_id` 可並存，優先使用此欄位）。回應 body 會包含 `id`，可留作下次的 `previous_response_id`。

**帶圖片的訊息（content 陣列）：**

```json
{
  "model": "grok-4-1-fast-reasoning",
  "input": [
    {
      "role": "user",
      "content": [
        {
          "type": "input_image",
          "image_url": "https://example.com/image.png",
          "detail": "high"
        },
        {
          "type": "input_text",
          "text": "請描述這張圖片"
        }
      ]
    }
  ],
  "tools": [{ "type": "web_search" }],
  "stream": false
}
```

`image_url` 也可為 base64：`data:image/jpeg;base64,/9j/4AAQ...`

### 2. `POST /v1/responses`（表單 + 可選檔案上傳）

適合需要上傳圖片檔的請求。

| 欄位       | 類型   | 必填 | 說明 |
|------------|--------|------|------|
| `input_raw`| string | 是   | JSON 字串：訊息陣列 |
| `tools_raw`| string | 否   | JSON 字串：工具陣列 |
| `model`    | string | 否   | 模型名稱，預設 `grok-4-1-fast-reasoning` |
| `stream`   | bool   | 否   | 是否串流回應，預設 false |
| `max_turns`| int    | 否   | 工具呼叫輪數上限 |
| `session_id` | string | 否 | 連續對話用，同值會快取上次 response_id，下次只送新訊息即可 |
| `previous_response_id` | string | 否 | 延續該次回應的對話（優先於 session 快取） |
| `files`    | 檔案   | 否   | 一或多個圖片檔，會插入最後一則 user 訊息的 content |

上傳的圖片會自動轉成 base64 並以 `input_image` 插入最後一則 user 訊息（文字保留）。使用 `session_id` 或 `previous_response_id` 延續對話時，`input_raw` 只需送**新的一則** user 訊息。

## 支援的工具類型

| type              | 說明 |
|-------------------|------|
| `web_search`      | 網路搜尋 |
| `x_search`        | X 平台搜尋 |
| `code_interpreter`| 程式執行（Python 沙箱） |
| `function`        | 自訂 Function Calling（需提供 name、description、parameters） |
| `file_search`     | Collections 檔案搜尋（需 vector_store_ids） |
| `mcp`             | 遠端 MCP 工具（需 server_url） |

`code_execution` 會自動對應為 `code_interpreter`。

## 連續請求快取（上下文記憶）

同一輪對話可透過 **session_id** 或 **previous_response_id** 延續，無需每次都傳完整歷史訊息。

- **session_id**：伺服器會記住該 session 的上一次 `response_id`（快取 TTL 30 天），下次請求只要帶同一個 `session_id` 與**新的一則** `input`，即會自動帶入 `previous_response_id` 給 xAI。
- **previous_response_id**：若你自行保存上一次回應的 `id`，可直接傳入，優先於 session 快取。

**範例（兩次請求同一對話）：**

1. 第一次：`POST /v1/responses/json` body = `{"session_id":"abc","input":[{"role":"user","content":"xAI 是什麼？"}],"tools":[{"type":"web_search"}],"stream":false}`  
   → 回應會包含 `"id": "resp_xxx"`，伺服器也會把 `resp_xxx` 存到 session `abc`。

2. 第二次：`POST /v1/responses/json` body = `{"session_id":"abc","input":[{"role":"user","content":"它和 OpenAI 有什麼不同？"}],"tools":[{"type":"web_search"}],"stream":false}`  
   → 會自動帶入 `previous_response_id: "resp_xxx"`，Grok 會延續上一輪上下文回答。

（串流時會從 SSE 中解析 `id` 並更新 session 快取，下一輪同 session 即可延續。）

## cURL 範例

**純 JSON（含工具、非串流）：**

```bash
curl -X POST "http://localhost:8000/v1/responses/json" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok-4-1-fast-reasoning",
    "input": [{"role": "user", "content": "xAI 最新消息"}],
    "tools": [{"type": "web_search"}, {"type": "x_search"}],
    "stream": false
  }'
```

**Windows PowerShell**（內建 `curl` 為別名，建議用以下其一）：

```powershell
# 方法 1：使用 curl.exe 並從檔案讀取 JSON（推薦）
'{"model":"grok-4-1-fast-reasoning","input":[{"role":"user","content":"xAI 最新消息"}],"tools":[{"type":"web_search"},{"type":"x_search"}],"stream":false}' | Set-Content -Encoding utf8 body.json
curl.exe -X POST "http://localhost:8000/v1/responses/json" -H "Content-Type: application/json" -d "@body.json"

# 方法 2：Invoke-RestMethod
$body = '{"model":"grok-4-1-fast-reasoning","input":[{"role":"user","content":"xAI latest news"}],"tools":[{"type":"web_search"}],"stream":false}'
Invoke-RestMethod -Uri "http://localhost:8000/v1/responses/json" -Method Post -ContentType "application/json; charset=utf-8" -Body $body
```

**表單 + 圖片上傳：**

```bash
curl -X POST "http://localhost:8000/v1/responses" \
  -F "input_raw=[{\"role\":\"user\",\"content\":\"描述這張圖片\"}]" \
  -F "tools_raw=[{\"type\":\"web_search\"}]" \
  -F "stream=false" \
  -F "files=@/path/to/image.png"
```

**串流：**

```bash
curl -X POST "http://localhost:8000/v1/responses/json" \
  -H "Content-Type: application/json" \
  -d '{"model":"grok-4-1-fast-reasoning","input":[{"role":"user","content":"今日頭條"}],"tools":[{"type":"web_search"}],"stream":true}'
```

## 語音對話（Grok Voice Agent）

聊天頁面點擊輸入列旁的 **🎤** 可開啟語音面板，透過 **Grok Voice Agent API** 進行即時語音對話：

- **連線**：前端 WebSocket 連到本機 `/ws/voice`，後端再轉發至 xAI `wss://api.x.ai/v1/realtime`，API Key 僅在後端使用。
- **麥克風**：連線後按「麥克風」開始說話；使用 server VAD 自動偵測說話結束並取得語音回覆。
- **逐字稿**：助理回覆的逐字稿會顯示在面板中。
- **語音選擇**：可選 Ara、Rex、Sal、Eve、Leo 等語音。

音訊格式為 PCM 16-bit、48 kHz（瀏覽器友善）。語音 API 僅在 **us-east-1** 區域可用。

**若出現 403 Forbidden / 連線失敗**：多半是 **xAI 端**拒絕連線，請確認：
1. API Key 有效且具 Voice / Realtime 權限；
2. 帳號可使用 Realtime（Voice Agent）API，且區域為 us-east-1。

## 環境變數

| 變數 | 必填 | 說明 |
|------|------|------|
| `XAI_API_KEY` | 是 | xAI API 金鑰（[console.x.ai](https://console.x.ai/)） |
| `XAI_DEFAULT_MODEL` | 否 | 預設模型，未指定時為 `grok-4-1-fast-reasoning` |

## 授權與注意事項

- 本專案僅轉發請求至 xAI API，請遵守 xAI 使用條款與計費規定。
- 請勿將 `.env` 或 API Key 提交至版本庫。
