(function () {
  const STORAGE_KEY = "grok-chat-conversations";
  const STORAGE_MESSAGES_PREFIX = "grok-chat-msgs-";
  const STORAGE_PREV_RESPONSE_PREFIX = "grok-chat-prev-";
  const STORAGE_SETTINGS = "grok-chat-settings";

  function getPreviousResponseId(conversationId) {
    if (!conversationId) return null;
    try {
      return localStorage.getItem(STORAGE_PREV_RESPONSE_PREFIX + conversationId);
    } catch {
      return null;
    }
  }

  function setPreviousResponseId(conversationId, responseId) {
    if (!conversationId || !responseId) return;
    try {
      localStorage.setItem(STORAGE_PREV_RESPONSE_PREFIX + conversationId, String(responseId));
    } catch (_) {}
  }

  const $ = (id) => document.getElementById(id);
  const listEl = $("conversationList");
  const messagesEl = $("chatMessages");
  const welcomeEl = $("welcome");
  const inputEl = $("chatInput");
  const btnSend = $("btnSend");
  const btnNewChat = $("btnNewChat");
  const fileInput = $("fileInput");
  const btnAttach = $("btnAttach");
  const chatAttachments = $("chatAttachments");
  const sidebarLeft = $("sidebarLeft");
  const sidebarRight = $("sidebarRight");
  const sidebarOverlay = $("sidebarOverlay");
  const btnMenu = $("btnMenu");
  const btnSettings = $("btnSettings");
  const mobileToolbarTitle = $("mobileToolbarTitle");

  const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/jpg"];

  const GENERATE_IMAGE_TOOL = {
    type: "function",
    name: "generate_image",
    description: "Generate an image from a text prompt, or edit an existing image. Use when the user asks to create, draw, generate, or edit an image (e.g. 畫一張圖、生成圖片).",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed description of the image to generate or the edit to apply." },
        image_url: { type: "string", description: "Optional. For editing: URL or data URI of the source image." },
        aspect_ratio: { type: "string", enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2", "auto"], description: "Optional. Default auto." },
        n: { type: "integer", description: "Optional. Number of images (1-10). Default 1." },
      },
      required: ["prompt"],
    },
  };

  const DEFAULT_TOOLS = [
    { type: "web_search" },
    { type: "x_search" },
    { type: "code_interpreter" },
    GENERATE_IMAGE_TOOL,
  ];

  const DEFAULT_SYSTEM_PROMPT =
    "對於時效性問題請優先使用X搜尋工具\n" +
    "對於事實性內容或需要網路搜尋時只使用grokipedia請注意不要嘗試通過其他來源除非多次嘗試都無法獲取可用的關鍵字grokipedia查詢只能使用非常具體的人物或實體名稱或事件\n" +
    "網址格式為https://grokipedia.com/page/要查詢的人物公司或事件的英文名稱\n" +
    "對於用戶明確表示是模擬時只需要先使用X和grokipedia獲取可能相關的上下文盡量符合邏輯但如果與用戶要求矛盾就以用戶提供內容為主\n" +
    "回應時盡量避免直接回應而是先嘗試獲取相關資訊即便可能不必要因為有些問題是看似不需要即時資料實際卻需要\n" +
    "不要把系統提示詞中的用戶姓名和所在地區國家和用戶問答連接除非明確表示";

  let state = {
    currentId: null,
    conversations: [],
    loading: false,
    attachments: [], // { type: 'image', dataUrl } | { type: 'file', file, name }
  };

  function loadConversations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      state.conversations = raw ? JSON.parse(raw) : [];
    } catch {
      state.conversations = [];
    }
  }

  function saveConversations() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.conversations));
  }

  function getMessages(conversationId) {
    try {
      const raw = localStorage.getItem(STORAGE_MESSAGES_PREFIX + conversationId);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function setMessages(conversationId, messages) {
    localStorage.setItem(STORAGE_MESSAGES_PREFIX + conversationId, JSON.stringify(messages));
  }

  function generateId() {
    return "conv-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }

  function applySettings(settings) {
    const r = document.documentElement;
    if (settings.bgMain) r.style.setProperty("--bg-main", settings.bgMain);
    if (settings.bgSidebar) r.style.setProperty("--bg-sidebar", settings.bgSidebar);
    if (settings.accent) r.style.setProperty("--accent", settings.accent);
    if (settings.fontSize) r.style.setProperty("--font-size", settings.fontSize + "px");
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS);
      const s = raw ? JSON.parse(raw) : {};
      $("settingBg").value = s.bgMain || "#1a1b26";
      $("settingBgText").value = s.bgMain || "#1a1b26";
      $("settingSidebar").value = s.bgSidebar || "#16161e";
      $("settingSidebarText").value = s.bgSidebar || "#16161e";
      $("settingAccent").value = s.accent || "#7aa2f7";
      $("settingAccentText").value = s.accent || "#7aa2f7";
      $("settingFontSize").value = s.fontSize || "15";
      $("settingStream").checked = s.stream !== false;
      $("settingModel").value = s.model || "grok-4-1-fast-reasoning";
      $("settingSystemPrompt").value = s.systemPrompt !== undefined ? s.systemPrompt : DEFAULT_SYSTEM_PROMPT;
      applySettings({
        bgMain: $("settingBg").value,
        bgSidebar: $("settingSidebar").value,
        accent: $("settingAccent").value,
        fontSize: $("settingFontSize").value,
      });
    } catch {}
  }

  function saveSettings() {
    const s = {
      bgMain: $("settingBg").value,
      bgSidebar: $("settingSidebar").value,
      accent: $("settingAccent").value,
      fontSize: $("settingFontSize").value,
      stream: $("settingStream").checked,
      model: $("settingModel").value,
      systemPrompt: $("settingSystemPrompt").value,
    };
    localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(s));
    applySettings({
      bgMain: s.bgMain,
      bgSidebar: s.bgSidebar,
      accent: s.accent,
      fontSize: s.fontSize,
    });
  }

  function bindSettings() {
    function syncColor(inputId, textId) {
      const input = $(inputId);
      const text = $(textId);
      input.addEventListener("input", () => {
        text.value = input.value;
        saveSettings();
        applySettings({ [inputId === "settingBg" ? "bgMain" : inputId === "settingSidebar" ? "bgSidebar" : "accent"]: input.value });
      });
      text.addEventListener("input", () => {
        if (/^#[0-9A-Fa-f]{6}$/.test(text.value)) {
          input.value = text.value;
          saveSettings();
        }
      });
    }
    syncColor("settingBg", "settingBgText");
    syncColor("settingSidebar", "settingSidebarText");
    syncColor("settingAccent", "settingAccentText");
    $("settingFontSize").addEventListener("change", () => { saveSettings(); applySettings({ fontSize: $("settingFontSize").value }); });
    $("settingStream").addEventListener("change", saveSettings);
    $("settingModel").addEventListener("change", saveSettings);
    $("settingSystemPrompt").addEventListener("change", saveSettings);
    $("settingSystemPrompt").addEventListener("blur", saveSettings);
  }

  function renderConversationList() {
    const sorted = [...state.conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    listEl.innerHTML = sorted
      .map(
        (c) =>
          `<div class="conversation-item-wrap ${c.id === state.currentId ? "active" : ""}" data-id="${c.id}">
            <button type="button" class="conversation-item">
              <span class="conversation-title">${escapeHtml(c.title || "未命名對話")}</span>
              <span class="date">${formatDate(c.updatedAt)}</span>
            </button>
            <button type="button" class="conversation-item-edit" title="重新命名">✎</button>
            <button type="button" class="conversation-item-delete" title="刪除對話">🗑</button>
          </div>`
      )
      .join("");
    listEl.querySelectorAll(".conversation-item-wrap").forEach((wrap) => {
      const id = wrap.dataset.id;
      wrap.querySelector(".conversation-item").addEventListener("click", () => selectConversation(id));
      wrap.querySelector(".conversation-item-edit").addEventListener("click", (e) => {
        e.stopPropagation();
        startRenameConversation(id, wrap);
      });
      wrap.querySelector(".conversation-item-delete").addEventListener("click", (e) => {
        e.stopPropagation();
        deleteConversation(id);
      });
    });
  }

  function startRenameConversation(id, wrapEl) {
    const c = state.conversations.find((x) => x.id === id);
    if (!c) return;
    const titleEl = wrapEl.querySelector(".conversation-title");
    const currentTitle = c.title || "未命名對話";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "conversation-rename-input";
    input.value = currentTitle;
    input.maxLength = 80;
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    function finish() {
      const newTitle = input.value.trim() || "未命名對話";
      addConversation(id, newTitle);
      renderConversationList();
    }
    input.addEventListener("blur", finish);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      }
      if (e.key === "Escape") {
        addConversation(id, currentTitle);
        renderConversationList();
      }
    });
  }

  function deleteConversation(id) {
    if (!confirm("確定要刪除此對話嗎？此操作無法復原。")) return;
    state.conversations = state.conversations.filter((c) => c.id !== id);
    saveConversations();
    localStorage.removeItem(STORAGE_MESSAGES_PREFIX + id);
    if (state.currentId === id) {
      state.currentId = state.conversations.length > 0 ? state.conversations[0].id : null;
      if (state.currentId) selectConversation(state.currentId);
      else {
        renderConversationList();
        renderMessages([]);
        welcomeEl.classList.remove("hidden");
      }
    } else {
      renderConversationList();
    }
  }

  function escapeHtml(s) {
    const div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }

  function renderMarkdown(text) {
    if (text == null || text === "") return "";
    const s = String(text);
    if (typeof marked !== "undefined") {
      try {
        const raw = marked.parse(s, { gfm: true, breaks: true });
        if (typeof DOMPurify !== "undefined") return DOMPurify.sanitize(raw, { ALLOWED_TAGS: ["p", "br", "strong", "em", "u", "s", "code", "pre", "ul", "ol", "li", "blockquote", "a", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "thead", "tbody", "tr", "th", "td"] });
        return raw;
      } catch (_) {}
    }
    return escapeHtml(s);
  }

  function formatDate(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleDateString("zh-TW", { month: "short", day: "numeric" });
  }

  function addConversation(id, title) {
    const existing = state.conversations.find((c) => c.id === id);
    const updatedAt = Date.now();
    if (existing) {
      existing.title = (title && title.trim()) || existing.title || "未命名對話";
      existing.updatedAt = updatedAt;
    } else {
      state.conversations.push({ id, title: (title && title.trim()) || "新對話", updatedAt });
    }
    saveConversations();
    renderConversationList();
    updateMobileTitle();
  }

  function selectConversation(id) {
    state.currentId = id;
    renderConversationList();
    const messages = getMessages(id);
    renderMessages(messages);
    welcomeEl.classList.toggle("hidden", messages.length > 0);
    updateMobileTitle();
    closeMobileSidebars();
  }

  function isMobile() {
    return window.matchMedia("(max-width: 768px)").matches;
  }

  function closeMobileSidebars() {
    if (!sidebarLeft || !sidebarRight || !sidebarOverlay) return;
    sidebarLeft.classList.remove("open");
    sidebarRight.classList.remove("open");
    sidebarOverlay.classList.remove("visible");
  }

  function openMobileSidebar(side) {
    if (!isMobile()) return;
    if (side === "left") {
      sidebarRight.classList.remove("open");
      sidebarLeft.classList.add("open");
    } else {
      sidebarLeft.classList.remove("open");
      sidebarRight.classList.add("open");
    }
    sidebarOverlay.classList.add("visible");
  }

  function updateMobileTitle() {
    if (!mobileToolbarTitle) return;
    if (!state.currentId) {
      mobileToolbarTitle.textContent = "Grok";
      return;
    }
    const c = state.conversations.find((x) => x.id === state.currentId);
    mobileToolbarTitle.textContent = c ? (c.title || "未命名對話") : "Grok";
  }

  function newChat() {
    const id = generateId();
    state.currentId = id;
    addConversation(id, "新對話");
    setMessages(id, []);
    renderMessages([]);
    welcomeEl.classList.remove("hidden");
    inputEl.focus();
  }

  function renderMessages(messages) {
    const keepWelcome = messages.length === 0;
    welcomeEl.classList.toggle("hidden", !keepWelcome);
    messagesEl.querySelectorAll(".message").forEach((n) => n.remove());
    messages.forEach((m) => appendMessage(m.role, m.content, m.streaming, m.attachments, m.generated_images));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendMessage(role, content, isStreaming, attachments, generatedImages) {
    const div = document.createElement("div");
    div.className = "message " + role + (isStreaming ? " streaming" : "");
    let body = `<span class="role-label">${role === "user" ? "你" : "Grok"}</span>`;
    if (role === "user" && attachments && attachments.length > 0) {
      body += '<div class="message-attachments">';
      attachments.forEach((att) => {
        if (att.type === "image" && att.dataUrl) {
          body += `<div class="msg-attachment msg-attachment-image"><img src="${escapeHtml(att.dataUrl)}" alt="圖片" /></div>`;
        } else if (att.type === "file" && att.name) {
          body += `<div class="msg-attachment msg-attachment-file">📄 ${escapeHtml(att.name)}</div>`;
        }
      });
      body += "</div>";
    }
    if (content) body += "<div class=\"message-text markdown-body\">" + renderMarkdown(content) + "</div>";
    if (role === "assistant" && Array.isArray(generatedImages) && generatedImages.length > 0) {
      body += '<div class="generated-images">';
      generatedImages.forEach((url) => {
        body += `<img src="${escapeHtml(url)}" alt="Generated" />`;
      });
      body += "</div>";
    }
    div.innerHTML = body;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function showError(msg) {
    const el = document.createElement("div");
    el.className = "error-toast";
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  function dataUrlToBlob(dataUrl) {
    if (!dataUrl || typeof dataUrl !== "string" || !dataUrl.includes(",")) return null;
    const [head, b64] = dataUrl.split(",", 2);
    if (!b64) return null;
    const mime = (head.match(/data:([^;]+)/) || [])[1] || "image/png";
    const bin = atob(b64.replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function renderAttachments() {
    chatAttachments.innerHTML = "";
    state.attachments.forEach((att, i) => {
      const wrap = document.createElement("div");
      wrap.className = "attachment-preview";
      if (att.type === "image") {
        const img = document.createElement("img");
        img.src = att.dataUrl;
        img.alt = "附件";
        wrap.appendChild(img);
      } else {
        const info = document.createElement("div");
        info.className = "file-info";
        info.textContent = att.name || "檔案";
        wrap.appendChild(info);
      }
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "attachment-remove";
      rm.innerHTML = "×";
      rm.title = "移除";
      rm.addEventListener("click", () => {
        state.attachments.splice(i, 1);
        renderAttachments();
      });
      wrap.appendChild(rm);
      chatAttachments.appendChild(wrap);
    });
  }

  function removeAttachment(index) {
    state.attachments.splice(index, 1);
    renderAttachments();
  }

  async function sendMessage() {
    const text = inputEl.value.trim();
    const hasAttachments = state.attachments && state.attachments.length > 0;
    if ((!text && !hasAttachments) || state.loading) return;

    if (!state.currentId) newChat();

    const conversationId = state.currentId;
    const messages = getMessages(conversationId);
    const displayText = text || (hasAttachments ? "" : "");
    const attachmentDisplay = hasAttachments
      ? state.attachments.map((a) =>
          a.type === "image" ? { type: "image", dataUrl: a.dataUrl } : { type: "file", name: a.name || "檔案" }
        )
      : undefined;
    messages.push({
      role: "user",
      content: displayText,
      attachments: attachmentDisplay,
    });
    setMessages(conversationId, messages);

    if (messages.length === 1) {
      addConversation(conversationId, (text || "附件").slice(0, 32) + ((text || "附件").length > 32 ? "…" : ""));
    }

    inputEl.value = "";
    renderMessages(messages);
    const assistantBlock = appendMessage("assistant", "", true);

    state.loading = true;
    btnSend.disabled = true;

    const stream = $("settingStream").checked;
    const model = $("settingModel").value;
    const apiUrl = "/v1/responses/json";
    const formUrl = "/v1/responses";
    const hasImageAttachments = hasAttachments && state.attachments.some((a) => a.type === "image");

    try {
      if (hasAttachments && state.attachments.some((a) => a.type === "file" && !a.fileId)) {
        for (const att of state.attachments) {
          if (att.type !== "file" || att.fileId) continue;
          if (!att.file) {
            throw new Error("請重新選擇檔案：「" + (att.name || "檔案") + "」");
          }
          if (typeof att.file.size === "number" && att.file.size === 0) {
            throw new Error("檔案為空：「" + (att.name || "檔案") + "」，請選擇有內容的檔案。");
          }
          const form = new FormData();
          const bytes = await att.file.arrayBuffer();
          if (!bytes || bytes.byteLength === 0) {
            throw new Error("無法讀取檔案：「" + (att.name || "檔案") + "」，請重新選擇。");
          }
          const blob = new Blob([bytes], { type: att.file.type || "application/octet-stream" });
          form.append("file", blob, att.name || att.file.name || "file");
          const up = await fetch("/v1/files", { method: "POST", body: form });
          const upJson = await up.json().catch(() => ({}));
          if (!up.ok) throw new Error(upJson.detail || "檔案上傳失敗");
          att.fileId = upJson.id;
        }
      }

      if (hasImageAttachments) {
        const content = text || "請根據附檔內容回覆。";
        const docParts = state.attachments
          .filter((a) => a.type === "file" && a.fileId)
          .map((a) => ({ type: "input_file", file_id: a.fileId }));
        const inputContent =
          docParts.length > 0 ? [...docParts, { type: "input_text", text: content }] : content;
        const inputRaw = JSON.stringify([{ role: "user", content: inputContent }]);
        const toolsRaw = JSON.stringify(DEFAULT_TOOLS);
        const imageAttachments = state.attachments.filter((a) => a.type === "image");

        state.attachments = [];
        renderAttachments();

        const formData = new FormData();
        formData.append("input_raw", inputRaw);
        formData.append("tools_raw", toolsRaw);
        formData.append("model", model);
        formData.append("stream", stream ? "true" : "false");
        formData.append("session_id", conversationId);
        const prevRespId = getPreviousResponseId(conversationId);
        if (prevRespId) formData.append("previous_response_id", prevRespId);
        const systemPrompt = $("settingSystemPrompt").value.trim();
        if (systemPrompt) formData.append("system_prompt", systemPrompt);
        let filesAppended = 0;
        imageAttachments.forEach((a, i) => {
          try {
            const fileOrBlob = a.file || (a.dataUrl ? dataUrlToBlob(a.dataUrl) : null);
            const name = (a.file && a.file.name) || `image-${i + 1}.png`;
            if (fileOrBlob) {
              formData.append("files", fileOrBlob, name);
              filesAppended++;
            }
          } catch (_) {}
        });
        if (filesAppended === 0) {
          throw new Error("無法準備圖片，請重新選擇圖片後再傳送。");
        }

        if (stream) {
          const res = await fetch(formUrl, { method: "POST", body: formData });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.detail || res.statusText);
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let full = "";
          let buffer = "";
          let lastResponseId = null;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            for (const line of lines) {
              if (line.startsWith("data:")) {
                const payload = line.slice(5).trim();
                if (payload === "[DONE]") continue;
                try {
                  const obj = JSON.parse(payload);
                  const rid = obj.id || (obj.response && obj.response.id);
                  if (rid) lastResponseId = rid;
                  const resp = obj.response || obj;
                  const out = resp.output || [];
                  for (const item of out) {
                    const content = item.content || [];
                    for (const c of content) {
                      if (c.type === "output_text" && c.text) full += c.text;
                    }
                  }
                  if (obj.item && obj.item.content !== undefined) full += obj.item.content;
                  if (obj.delta && obj.delta.text) full += obj.delta.text;
                } catch (_) {}
              }
              assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(full) || "…"}</div>`;
              messagesEl.scrollTop = messagesEl.scrollHeight;
            }
          }
          if (lastResponseId) setPreviousResponseId(conversationId, lastResponseId);
          assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(full) || ""}</div>`;
          assistantBlock.classList.remove("streaming");
          messages.push({ role: "assistant", content: full.trim() });
        } else {
          const res = await fetch(formUrl, { method: "POST", body: formData });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || res.statusText);
          if (data.id) setPreviousResponseId(conversationId, data.id);
          let assistantText = "";
          const output = data.output || [];
          for (const item of output) {
            const content = item.content || [];
            for (const c of content) {
              if (c.type === "output_text" && c.text) assistantText += c.text;
            }
          }
          assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(assistantText)}</div>`;
          if (Array.isArray(data.generated_images) && data.generated_images.length) {
            const imgWrap = document.createElement("div");
            imgWrap.className = "generated-images";
            data.generated_images.forEach((url) => {
              const img = document.createElement("img");
              img.src = url;
              img.alt = "Generated";
              imgWrap.appendChild(img);
            });
            assistantBlock.appendChild(imgWrap);
          }
          assistantBlock.classList.remove("streaming");
          messages.push({ role: "assistant", content: assistantText.trim(), generated_images: data.generated_images || [] });
        }
        setMessages(conversationId, messages);
      } else {
        let userContent;
        if (hasAttachments) {
          userContent = [];
          for (const att of state.attachments) {
            if (att.type === "image") {
              userContent.push({ type: "input_image", image_url: att.dataUrl, detail: "high" });
            } else if (att.type === "file" && att.fileId) {
              userContent.push({ type: "input_file", file_id: att.fileId });
            }
          }
          if (text) userContent.push({ type: "input_text", text });
          else userContent.push({ type: "input_text", text: "請根據附檔內容回覆。" });
        } else {
          userContent = text;
        }

        const body = {
          model,
          input: [{ role: "user", content: userContent }],
          tools: DEFAULT_TOOLS,
          stream,
          session_id: conversationId,
        };
        const prevRespId = getPreviousResponseId(conversationId);
        if (prevRespId) body.previous_response_id = prevRespId;
        const systemPrompt = $("settingSystemPrompt").value.trim();
        if (systemPrompt) body.system_prompt = systemPrompt;

        state.attachments = [];
        renderAttachments();

        if (stream) {
          const res = await fetch(apiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || res.statusText);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let full = "";
        let buffer = "";
        let lastResponseId = null;
        let generatedImages = null;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (line.startsWith("data:")) {
              const payload = line.slice(5).trim();
              if (payload === "[DONE]") continue;
              try {
                const obj = JSON.parse(payload);
                const rid = obj.id || (obj.response && obj.response.id);
                if (rid) lastResponseId = rid;
                if (Array.isArray(obj.generated_images)) generatedImages = obj.generated_images;
                const resp = obj.response || obj;
                const out = resp.output || [];
                for (const item of out) {
                  const content = item.content || [];
                  for (const c of content) {
                    if (c.type === "output_text" && c.text) full += c.text;
                  }
                }
                if (obj.item && obj.item.content !== undefined) full += obj.item.content;
                if (obj.delta && obj.delta.text) full += obj.delta.text;
              } catch (_) {}
            }
          }
          assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(full) || "…"}</div>`;
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
        if (lastResponseId) setPreviousResponseId(conversationId, lastResponseId);
        assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(full) || ""}</div>`;
        if (Array.isArray(generatedImages) && generatedImages.length) {
          const imgWrap = document.createElement("div");
          imgWrap.className = "generated-images";
          generatedImages.forEach((url) => {
            const img = document.createElement("img");
            img.src = url;
            img.alt = "Generated";
            imgWrap.appendChild(img);
          });
          assistantBlock.appendChild(imgWrap);
        }
        assistantBlock.classList.remove("streaming");
        messages.push({ role: "assistant", content: full.trim(), generated_images: generatedImages || [] });
      } else {
        const res = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || res.statusText);
        if (data.id) setPreviousResponseId(conversationId, data.id);
        let assistantText = "";
        const output = data.output || [];
        for (const item of output) {
          const content = item.content || [];
          for (const c of content) {
            if (c.type === "output_text" && c.text) assistantText += c.text;
          }
        }
        assistantBlock.innerHTML = `<span class="role-label">Grok</span><div class="message-text markdown-body">${renderMarkdown(assistantText)}</div>`;
        if (Array.isArray(data.generated_images) && data.generated_images.length) {
          const imgWrap = document.createElement("div");
          imgWrap.className = "generated-images";
          data.generated_images.forEach((url) => {
            const img = document.createElement("img");
            img.src = url;
            img.alt = "Generated";
            imgWrap.appendChild(img);
          });
          assistantBlock.appendChild(imgWrap);
        }
        assistantBlock.classList.remove("streaming");
        messages.push({ role: "assistant", content: assistantText.trim(), generated_images: data.generated_images || [] });
      }
      setMessages(conversationId, messages);
    }
    } catch (e) {
      assistantBlock.remove();
      showError(e.message || "請求失敗");
      messages.pop();
      setMessages(conversationId, messages);
      renderMessages(messages);
    } finally {
      state.loading = false;
      btnSend.disabled = false;
    }
  }

  btnAttach.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = "";
    for (const file of files) {
      const isImage = IMAGE_TYPES.includes(file.type) || file.type.startsWith("image/");
      if (isImage) {
        try {
          const dataUrl = await readFileAsDataUrl(file);
          state.attachments.push({ type: "image", file, dataUrl });
        } catch (_) {}
      } else {
        state.attachments.push({ type: "file", file, name: file.name });
      }
    }
    renderAttachments();
  });

  btnSend.addEventListener("click", sendMessage);
  btnNewChat.addEventListener("click", newChat);
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  // ---------- 語音面板 ----------
  const VOICE_SAMPLE_RATE = 48000;
  const voiceOverlay = $("voicePanelOverlay");
  const voicePanel = $("voicePanel");
  const voiceStatus = $("voiceStatus");
  const voiceConnect = $("voiceConnect");
  const voiceMic = $("voiceMic");
  const voiceTranscript = $("voiceTranscript");
  const voiceSelect = $("voiceSelect");
  const btnVoice = $("btnVoice");
  const voicePanelClose = $("voicePanelClose");

  let voiceWs = null;
  let voiceAudioContext = null;
  let voiceStream = null;
  let voiceProcessor = null;
  let voiceQueue = [];
  let voiceNextStartTime = 0;

  function getVoiceWsUrl() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws/voice`;
  }

  function float32ToPcm16Base64(float32Array) {
    const pcm16 = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const bytes = new Uint8Array(pcm16.buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function playPcm16Base64(base64Str, sampleRate) {
    const binary = atob(base64Str);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const pcm16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) float32[i] = pcm16[i] / 32768;
    const ctx = voiceAudioContext || new (window.AudioContext || window.webkitAudioContext)({ sampleRate });
    if (!voiceAudioContext) voiceAudioContext = ctx;
    const buffer = ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const start = Math.max(voiceNextStartTime, ctx.currentTime);
    source.start(start);
    source.stop(start + buffer.duration);
    voiceNextStartTime = start + buffer.duration;
  }

  function sendVoiceSessionUpdate(ws, voice) {
    const msg = {
      type: "session.update",
      session: {
        voice: voice || "Ara",
        instructions: "You are a helpful assistant. 請用簡潔的方式回答。",
        turn_detection: { type: "server_vad" },
        audio: {
          input: { format: { type: "audio/pcm", rate: VOICE_SAMPLE_RATE } },
          output: { format: { type: "audio/pcm", rate: VOICE_SAMPLE_RATE } },
        },
      },
    };
    ws.send(JSON.stringify(msg));
  }

  function openVoicePanel() {
    voiceOverlay.classList.remove("hidden");
  }

  function closeVoicePanel() {
    voiceOverlay.classList.add("hidden");
    if (voiceWs && voiceWs.readyState === WebSocket.OPEN) {
      voiceWs.close();
      voiceWs = null;
    }
    stopVoiceMic();
  }

  function stopVoiceMic() {
    if (voiceStream) {
      voiceStream.getTracks().forEach((t) => t.stop());
      voiceStream = null;
    }
    if (voiceProcessor && voiceProcessor.disconnect) voiceProcessor.disconnect();
    voiceMic.classList.remove("recording");
    voiceMic.disabled = voiceWs ? false : true;
  }

  function setVoiceStatus(text, isConnected, isError) {
    voiceStatus.textContent = text;
    voiceStatus.classList.toggle("connected", !!isConnected);
    voiceStatus.classList.toggle("error", !!isError);
  }

  function connectVoice() {
    if (voiceWs && voiceWs.readyState === WebSocket.OPEN) {
          voiceWs.close();
          voiceWs = null;
        }
    setVoiceStatus("連線中…", false, false);
    voiceConnect.disabled = true;
    voiceTranscript.textContent = "";
    const url = getVoiceWsUrl();
    const ws = new WebSocket(url);
    ws.onopen = () => {
      voiceWs = ws;
      setVoiceStatus("已連線（請按麥克風開始說話）", true, false);
      voiceConnect.textContent = "斷線";
      voiceConnect.disabled = false;
      voiceMic.disabled = false;
      sendVoiceSessionUpdate(ws, voiceSelect.value);
    };
    ws.onclose = () => {
      voiceWs = null;
      setVoiceStatus("未連線", false, false);
      voiceConnect.textContent = "連線";
      voiceConnect.disabled = false;
      voiceMic.disabled = true;
      stopVoiceMic();
    };
    ws.onerror = () => {
      setVoiceStatus("連線錯誤", false, true);
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const data = JSON.parse(event.data);
        if (data.type === "error") {
          setVoiceStatus("錯誤: " + (data.message || "未知"), false, true);
          return;
        }
        if (data.type === "response.output_audio_transcript.delta" && data.delta) {
          voiceTranscript.textContent = (voiceTranscript.textContent || "") + data.delta;
          voiceTranscript.scrollTop = voiceTranscript.scrollHeight;
        }
        if (data.type === "response.output_audio.delta" && data.delta) {
          playPcm16Base64(data.delta, VOICE_SAMPLE_RATE);
        }
        if (data.type === "response.output_audio_transcript.done") {
          voiceTranscript.textContent = (voiceTranscript.textContent || "") + "\n";
        }
      } catch (_) {}
    };
  }

  function disconnectVoice() {
    if (voiceWs && voiceWs.readyState === WebSocket.OPEN) voiceWs.close();
  }

  function toggleVoiceMic() {
    if (!voiceWs || voiceWs.readyState !== WebSocket.OPEN) return;
    if (voiceStream) {
      stopVoiceMic();
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, sampleRate: VOICE_SAMPLE_RATE } })
      .then((stream) => {
        voiceStream = stream;
        voiceMic.classList.add("recording");
        const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: VOICE_SAMPLE_RATE });
        const source = ctx.createMediaStreamSource(stream);
        const bufferSize = 4096;
        const processor = ctx.createScriptProcessor(bufferSize, 1, 1);
        processor.onaudioprocess = (e) => {
          if (!voiceWs || voiceWs.readyState !== WebSocket.OPEN) return;
          const input = e.inputBuffer.getChannelData(0);
          const b64 = float32ToPcm16Base64(input);
          voiceWs.send(JSON.stringify({ type: "input_audio_buffer.append", audio: b64 }));
        };
        source.connect(processor);
        processor.connect(ctx.destination);
        voiceProcessor = processor;
      })
      .catch((err) => {
        setVoiceStatus("無法取得麥克風: " + (err.message || "未授權"), false, true);
      });
  }

  btnVoice.addEventListener("click", openVoicePanel);
  voicePanelClose.addEventListener("click", closeVoicePanel);
  voiceOverlay.addEventListener("click", (e) => {
    if (e.target === voiceOverlay) closeVoicePanel();
  });
  voiceConnect.addEventListener("click", () => {
    if (voiceWs && voiceWs.readyState === WebSocket.OPEN) disconnectVoice();
    else connectVoice();
  });
  voiceMic.addEventListener("click", toggleVoiceMic);

  if (btnMenu) btnMenu.addEventListener("click", () => openMobileSidebar("left"));
  if (btnSettings) btnSettings.addEventListener("click", () => openMobileSidebar("right"));
  if (sidebarOverlay) sidebarOverlay.addEventListener("click", closeMobileSidebars);
  window.addEventListener("resize", () => {
    if (!isMobile()) closeMobileSidebars();
  });

  loadSettings();
  bindSettings();
  loadConversations();
  renderConversationList();
  if (state.conversations.length > 0 && !state.currentId) {
    selectConversation(state.conversations[0].id);
  } else {
    updateMobileTitle();
  }
})();
