/*
 * AI 비서실 · 피클 × 뮤즈 — 프런트엔드
 *
 * 보안 원칙
 *  - 세션 토큰은 sessionStorage 에만 둔다 (localStorage/쿠키 사용 안 함).
 *  - 외부 문자열(내 입력, AI 답변, 주제)은 전부 textContent 로만 DOM 에 넣는다 (innerHTML 금지).
 *  - API 가 401 을 주면 즉시 로그인 화면으로 돌아간다.
 */
(function () {
  "use strict";

  var CONFIG = window.APP_CONFIG || {};
  var STORAGE = {
    session: "ai_office_session",
    mode: "ai_office_mode",
    turns: "ai_office_turns",
    target: "ai_office_target"
  };
  var POLL_REPLIES_MS = 25000; // 비서실 지시: 답장 25초 폴링
  var POLL_FEED_MS = 28000; // 에이전트 채팅방: 28초 피드 동기화
  var TOAST_MS = 3600;
  var MAX_MESSAGE = 4000;
  var MEETING_CHOICES = [4, 6, 8];

  var dom = {};
  var state = {
    session: null,
    tab: "command",
    mode: "single",
    turns: 4,
    target: "muse",
    items: [],
    compact: false,
    busy: false,
    sending: false,
    replyTimer: null,
    feedTimer: null,
    quickTimer: null,
    toastTimer: null,
    gisReady: false,
    leaving: false,
    firstRenderDone: false
  };

  // ------------------------------------------------------------------
  // 작은 도우미
  // ------------------------------------------------------------------
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function apiBase() {
    return String(CONFIG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  }

  function configReady() {
    return !!(String(CONFIG.GOOGLE_CLIENT_ID || "").trim() && apiBase());
  }

  function safeGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (e) {
      /* 저장할 수 없는 환경이면 무시 */
    }
  }

  function safeRemove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (e) {
      /* 무시 */
    }
  }

  function ApiError(kind, status, detail, retryAfter) {
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.detail = detail || "";
    this.retryAfter = retryAfter || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  // ------------------------------------------------------------------
  // API
  // ------------------------------------------------------------------
  async function api(path, options) {
    var opts = options || {};
    var base = apiBase();
    if (!base) throw new ApiError("config", 0, "relay base url missing", 0);

    var headers = { Accept: "application/json" };
    if (opts.auth !== false && state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }
    var init = {
      method: opts.method || "GET",
      headers: headers,
      cache: "no-store",
      credentials: "omit",
      mode: "cors"
    };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    var res;
    try {
      res = await fetch(base + path, init);
    } catch (e) {
      throw new ApiError("network", 0, "network error", 0);
    }

    if (res.status === 401) {
      if (opts.auth !== false) handleUnauthorized();
      throw new ApiError("unauthorized", 401, "unauthorized", 0);
    }
    if (res.status === 429) {
      var retry = parseInt(res.headers.get("Retry-After") || "", 10);
      throw new ApiError("rate", 429, "rate limited", isNaN(retry) || retry <= 0 ? 30 : retry);
    }

    var data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    if (!res.ok) {
      var detail = data && typeof data.detail === "string" ? data.detail : "error";
      throw new ApiError("http", res.status, detail, 0);
    }
    return data || {};
  }

  // ------------------------------------------------------------------
  // 세션
  // ------------------------------------------------------------------
  function readSession() {
    var raw = safeGet(STORAGE.session);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== "string" || !parsed.token) return null;
      if (parsed.exp && Date.now() > parsed.exp - 10000) {
        safeRemove(STORAGE.session);
        return null;
      }
      return parsed;
    } catch (e) {
      safeRemove(STORAGE.session);
      return null;
    }
  }

  function saveSession(payload) {
    var exp = payload && payload.expires_at ? Date.parse(payload.expires_at) : Date.now() + 24 * 3600 * 1000;
    var session = {
      token: payload.session_token,
      email: payload.email || "",
      exp: isNaN(exp) ? Date.now() + 24 * 3600 * 1000 : exp
    };
    state.session = session;
    safeSet(STORAGE.session, JSON.stringify(session));
  }

  function clearSession() {
    state.session = null;
    safeRemove(STORAGE.session);
  }

  // ------------------------------------------------------------------
  // 화면 전환
  // ------------------------------------------------------------------
  function show(which) {
    if (dom.boot) dom.boot.classList.toggle("hidden", which !== "boot");
    if (dom.loginView) dom.loginView.classList.toggle("hidden", which !== "login");
    if (dom.appView) dom.appView.classList.toggle("hidden", which !== "app");
  }

  function setLoginNote(text) {
    if (dom.loginNote) dom.loginNote.textContent = text || "";
  }

  function showLogin(message) {
    stopTimers();
    show("login");
    setLoginNote(message || "");
    if (!configReady()) {
      setLoginNote("config.js 의 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 먼저 채워 주세요.");
      return;
    }
    mountGoogleButton(0);
  }

  function logout(message) {
    clearSession();
    stopTimers();
    state.items = [];
    showLogin(message || "");
    if (state.gisReady && window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (e) {
        /* 무시 */
      }
    }
  }

  function handleUnauthorized() {
    if (state.leaving) return;
    state.leaving = true;
    setTimeout(function () {
      state.leaving = false;
    }, 50);
    logout("세션이 끝났어요. 다시 로그인해 주세요.");
  }

  // ------------------------------------------------------------------
  // Google 로그인 (GIS)
  // ------------------------------------------------------------------
  function mountGoogleButton(attempt) {
    var g = window.google;
    if (g && g.accounts && g.accounts.id) {
      try {
        g.accounts.id.initialize({
          client_id: String(CONFIG.GOOGLE_CLIENT_ID || "").trim(),
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true
        });
        var host = dom.gsiHost;
        while (host.firstChild) host.removeChild(host.firstChild);
        var width = Math.max(200, Math.min(300, host.clientWidth || 260));
        g.accounts.id.renderButton(host, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "signin_with",
          shape: "pill",
          logo_alignment: "left",
          locale: "ko",
          width: width
        });
        state.gisReady = true;
      } catch (e) {
        setLoginNote("Google 로그인 버튼을 만들지 못했어요. 잠시 뒤 새로 고쳐 주세요.");
      }
      return;
    }
    if (attempt >= 24) {
      setLoginNote("Google 로그인 스크립트를 불러오지 못했어요. 네트워크나 광고 차단을 확인해 주세요.");
      return;
    }
    setTimeout(function () {
      mountGoogleButton(attempt + 1);
    }, 400);
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    setLoginNote("확인 중…");
    try {
      var data = await api("/api/auth/google", {
        method: "POST",
        auth: false,
        body: { id_token: response.credential }
      });
      if (!data || !data.session_token) throw new ApiError("http", 500, "no token", 0);
      saveSession(data);
      setLoginNote("");
      enterApp();
    } catch (err) {
      if (err.status === 403) {
        setLoginNote("이 계정은 허용 목록에 없어요. 주인 계정으로 로그인해 주세요.");
      } else if (err.status === 503) {
        setLoginNote("구글 확인 서버에 닿지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      } else if (err.status === 429) {
        setLoginNote("시도가 잠깐 많았어요. " + (err.retryAfter || 30) + "초 뒤에 다시 시도해 주세요.");
      } else {
        setLoginNote("로그인하지 못했어요. 다시 시도해 주세요.");
      }
    }
  }

  // ------------------------------------------------------------------
  // 앱 시작
  // ------------------------------------------------------------------
  function enterApp() {
    if (!state.session) {
      showLogin();
      return;
    }
    show("app");
    if (dom.who) dom.who.textContent = state.session.email || "";
    restorePrefs();
    applyMode();
    switchTab(state.tab === "room" ? "room" : "command");
    startTimers();
  }

  function restorePrefs() {
    var savedMode = safeGet(STORAGE.mode);
    if (savedMode === "meeting" || savedMode === "single") state.mode = savedMode;

    var savedTurns = parseInt(safeGet(STORAGE.turns) || "", 10);
    if (MEETING_CHOICES.indexOf(savedTurns) !== -1) state.turns = savedTurns;

    var savedTarget = safeGet(STORAGE.target);
    if (savedTarget === "muse" || savedTarget === "pickle") state.target = savedTarget;
  }

  function startTimers() {
    stopTimers();
    state.replyTimer = setInterval(function () {
      if (document.hidden || state.tab !== "command") return;
      refreshReplies();
    }, POLL_REPLIES_MS);
    state.feedTimer = setInterval(function () {
      if (document.hidden || state.tab !== "room") return;
      refreshFeed();
    }, POLL_FEED_MS);
  }

  function stopTimers() {
    if (state.replyTimer) clearInterval(state.replyTimer);
    if (state.feedTimer) clearInterval(state.feedTimer);
    if (state.quickTimer) clearTimeout(state.quickTimer);
    state.replyTimer = null;
    state.feedTimer = null;
    state.quickTimer = null;
  }

  // ------------------------------------------------------------------
  // 동기화
  // ------------------------------------------------------------------
  async function refreshFeed() {
    try {
      var data = await api("/api/agent-chat/feed?limit=100");
      state.items = Array.isArray(data.items) ? data.items.slice() : [];
      renderAll();
      if (dom.roomStatus) dom.roomStatus.textContent = "마지막 확인 " + timeLabel() + " · 28초마다";
    } catch (err) {
      handlePollError(err);
    }
  }

  async function refreshReplies() {
    try {
      var data = await api("/api/muse-chat/replies?limit=50");
      var items = Array.isArray(data.items) ? data.items : [];
      // 먼저 피드를 받아 두면 화면 맥락이 맞는다 (실패해도 답장 표시는 계속)
      if (!state.items.length) {
        try {
          var feed = await api("/api/agent-chat/feed?limit=100");
          state.items = Array.isArray(feed.items) ? feed.items.slice() : [];
        } catch (e) {
          /* 피드 실패는 무시하고 답장만 반영 */
        }
      }
      if (items.length) mergeItems(items);
      renderAll();

      if (items.length) {
        // 화면에 표시한 직후 ack
        await api("/api/muse-chat/ack", {
          method: "POST",
          body: { ids: items.map(function (it) { return it.id; }) }
        });
      }
    } catch (err) {
      handlePollError(err);
    }
  }

  function mergeItems(incoming) {
    if (!Array.isArray(incoming) || !incoming.length) return;
    var map = Object.create(null);
    state.items.forEach(function (it) {
      if (it && it.id) map[it.id] = it;
    });
    incoming.forEach(function (it) {
      if (it && it.id) {
        var prev = map[it.id] || {};
        map[it.id] = Object.assign({}, prev, it);
      }
    });
    state.items = Object.keys(map)
      .map(function (k) {
        return map[k];
      })
      .sort(function (a, b) {
        return (a.seq || 0) - (b.seq || 0);
      });
  }

  function handlePollError(err) {
    if (!err || err.kind === "unauthorized") return;
    if (err.kind === "rate") {
      toast("잠깐 요청이 많았어요. " + (err.retryAfter || 30) + "초 뒤에 다시 확인할게요");
      return;
    }
    if (err.kind === "network") {
      if (dom.commandStatus) dom.commandStatus.textContent = "연결이 잠깐 끊겼어요 · 다시 확인할게요";
    }
  }

  // ------------------------------------------------------------------
  // 렌더링
  // ------------------------------------------------------------------
  function speakerOf(source) {
    return source === "pickle" ? "피클AI" : "메타 뮤즈";
  }

  function stripMeetingHead(text) {
    return String(text || "").replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "");
  }

  function meetingTag(item) {
    if (!item || !item.meeting_id || !item.turn_index) return "";
    var max = item.max_turns || 0;
    return "회의 " + item.turn_index + "/" + max;
  }

  function myMessage(text, tag) {
    var row = el("div", "msg mine");
    row.appendChild(el("div", "avatar", "나"));
    var col = el("div", "msg-col");
    col.appendChild(el("div", "name", "나"));
    col.appendChild(el("div", "bubble", text));
    if (tag) col.appendChild(el("div", "meta-tag", tag));
    row.appendChild(col);
    return row;
  }

  function agentAvatar(isPickle) {
    return el("div", "avatar " + (isPickle ? "pickle" : "muse"), isPickle ? "피" : "뮤");
  }

  function agentName(isPickle) {
    return el("div", "name " + (isPickle ? "pickle" : "muse"), isPickle ? "피클AI" : "메타 뮤즈");
  }

  function agentBubble(item) {
    var isPickle = item.source === "pickle";
    var row = el("div", "msg");
    row.appendChild(agentAvatar(isPickle));
    var col = el("div", "msg-col");
    col.appendChild(agentName(isPickle));
    col.appendChild(el("div", "bubble " + (isPickle ? "pickle" : "muse"), String(item.reply || "")));
    var tag = meetingTag(item);
    if (tag) col.appendChild(el("div", "meta-tag", tag));
    row.appendChild(col);
    return row;
  }

  function agentTyping(item) {
    var isPickle = item.source === "pickle";
    var row = el("div", "msg");
    row.appendChild(agentAvatar(isPickle));
    var col = el("div", "msg-col");
    col.appendChild(agentName(isPickle));
    var bubble = el("div", "bubble " + (isPickle ? "pickle" : "muse"));
    bubble.setAttribute("aria-label", speakerOf(item.source) + " 답변을 기다리는 중");
    var dots = el("span", "typing");
    dots.appendChild(el("i"));
    dots.appendChild(el("i"));
    dots.appendChild(el("i"));
    bubble.appendChild(dots);
    col.appendChild(bubble);
    var tag = meetingTag(item);
    if (tag) col.appendChild(el("div", "meta-tag", tag));
    row.appendChild(col);
    return row;
  }

  function relayBadge(item) {
    var verb = item.status === "pending" ? "전달 중" : "전달 완료";
    var text = "🤝 회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 0) + " · " + speakerOf(item.source) + "에게 " + verb;
    var wrap = el("div", "relay-badge");
    wrap.appendChild(el("span", null, text));
    return wrap;
  }

  function renderThread(container, options) {
    if (!container) return;
    var opts = options || {};
    var stick = state.firstRenderDone ? nearBottom(container) : true;
    var items = state.items.slice().sort(function (a, b) {
      return (a.seq || 0) - (b.seq || 0);
    });

    container.replaceChildren();
    if (!items.length) {
      container.appendChild(el("p", "empty", opts.emptyText || ""));
      return;
    }

    items.forEach(function (item) {
      if (!item || !item.id) return;
      var isMeeting = !!item.meeting_id;
      var turn = item.turn_index || 1;
      var isRelay = isMeeting && turn >= 2;

      if (isRelay) {
        // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지
        if (!opts.compact) container.appendChild(relayBadge(item));
        if (item.reply) container.appendChild(agentBubble(item));
        else if (item.status === "pending") container.appendChild(agentTyping(item));
        return;
      }

      // 1턴(또는 1회 질문): 내 말풍선 — 회의면 머리말을 떼고 주제만
      var text = isMeeting ? stripMeetingHead(item.message) : String(item.message || "");
      if (!opts.compact || !isMeeting) {
        container.appendChild(myMessage(text, isMeeting ? "회의 " + turn + "/" + (item.max_turns || 0) : ""));
      }
      if (item.reply) container.appendChild(agentBubble(item));
      else if (item.status === "pending") container.appendChild(agentTyping(item));
    });

    if (stick) scrollToEnd(container);
  }

  function renderAll() {
    renderThread(dom.commandThread, {
      compact: false,
      emptyText: "아직 지시가 없어요.\n아래에 적어 보내면 뮤즈나 피클이 답해요."
    });
    renderThread(dom.roomThread, {
      compact: state.compact,
      emptyText: "대화가 아직 없어요.\n'비서실 지시' 탭에서 회의를 시작해 보세요."
    });
    updateStatus();
    state.firstRenderDone = true;
  }

  function updateStatus() {
    if (!dom.commandStatus) return;
    var pending = state.items.filter(function (it) {
      return it && it.status === "pending";
    });
    if (!pending.length) {
      dom.commandStatus.textContent = "대기 중인 지시가 없어요";
      return;
    }
    var last = pending[pending.length - 1];
    var text = "다음 답변을 기다려요 · " + speakerOf(last.source);
    if (last.meeting_id && last.turn_index && last.max_turns) {
      text += " (회의 " + last.turn_index + "/" + last.max_turns + ")";
    }
    dom.commandStatus.textContent = text;
  }

  function nearBottom(container) {
    if (!container) return true;
    return container.scrollHeight - container.scrollTop - container.clientHeight < 90;
  }

  function scrollToEnd(container) {
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }

  function timeLabel() {
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, "0");
    var mm = String(now.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  // ------------------------------------------------------------------
  // 입력 / 전송
  // ------------------------------------------------------------------
  function autoGrow() {
    if (!dom.input) return;
    dom.input.style.height = "auto";
    dom.input.style.height = Math.min(120, dom.input.scrollHeight || 40) + "px";
  }

  function setSending(on) {
    state.sending = on;
    if (dom.sendBtn) {
      dom.sendBtn.disabled = on;
      dom.sendBtn.textContent = on ? "보내는 중" : "보내기";
    }
  }

  async function sendMessage() {
    if (state.busy || !state.session) return;
    var text = dom.input ? dom.input.value.trim() : "";
    if (!text) {
      toast("보낼 내용을 적어 주세요");
      if (dom.input) dom.input.focus();
      return;
    }
    if (text.length > MAX_MESSAGE) text = text.slice(0, MAX_MESSAGE);

    state.busy = true;
    setSending(true);
    var isMeeting = state.mode === "meeting";
    var payload = {
      message: text,
      target: state.target,
      meeting_turns: isMeeting ? state.turns : 1
    };

    try {
      var data = await api("/api/muse-chat/send", { method: "POST", body: payload });
      if (data && data.item) mergeItems([data.item]);
      dom.input.value = "";
      autoGrow();
      renderAll();
      scrollToEnd(dom.commandThread);
      toast(isMeeting ? "회의 " + state.turns + "턴을 시작했어요" : "전달했어요");
      scheduleQuickPoll();
    } catch (err) {
      if (err.kind === "rate") {
        toast("요청이 잠깐 많았어요. " + (err.retryAfter || 30) + "초 뒤에 다시 보내 주세요");
      } else if (err.status === 422) {
        toast("보낼 수 없는 내용이에요 (1~4000자)");
      } else if (err.kind === "network") {
        toast("보내지 못했어요. 연결을 확인해 주세요");
      } else if (err.kind !== "unauthorized") {
        toast("보내지 못했어요. 잠시 뒤 다시 시도해 주세요");
      }
    } finally {
      state.busy = false;
      setSending(false);
    }
  }

  function scheduleQuickPoll() {
    if (state.quickTimer) clearTimeout(state.quickTimer);
    state.quickTimer = setTimeout(function () {
      if (state.tab === "command") refreshReplies();
      else refreshFeed();
    }, 4000);
  }

  // ------------------------------------------------------------------
  // UI 상태
  // ------------------------------------------------------------------
  function switchTab(name) {
    state.tab = name === "room" ? "room" : "command";
    var isCmd = state.tab === "command";
    if (dom.tabCommand) {
      dom.tabCommand.classList.toggle("on", isCmd);
      dom.tabCommand.setAttribute("aria-selected", String(isCmd));
    }
    if (dom.tabRoom) {
      dom.tabRoom.classList.toggle("on", !isCmd);
      dom.tabRoom.setAttribute("aria-selected", String(!isCmd));
    }
    if (dom.panelCommand) dom.panelCommand.classList.toggle("hidden", !isCmd);
    if (dom.panelRoom) dom.panelRoom.classList.toggle("hidden", isCmd);

    if (isCmd) {
      refreshReplies();
      scrollToEnd(dom.commandThread);
    } else {
      refreshFeed();
      scrollToEnd(dom.roomThread);
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    safeSet(STORAGE.mode, state.mode);
    applyMode();
    if (dom.input) dom.input.focus();
  }

  function setTurns(turns) {
    if (MEETING_CHOICES.indexOf(turns) === -1) return;
    state.turns = turns;
    safeSet(STORAGE.turns, String(turns));
    applyTurns();
    updateComposerText();
  }

  function setTarget(target) {
    state.target = target === "pickle" ? "pickle" : "muse";
    safeSet(STORAGE.target, state.target);
    applyTarget();
    updateComposerText();
  }

  function applyMode() {
    var isMeeting = state.mode === "meeting";
    if (dom.modeSingle) {
      dom.modeSingle.classList.toggle("on", !isMeeting);
      dom.modeSingle.setAttribute("aria-pressed", String(!isMeeting));
    }
    if (dom.modeMeeting) {
      dom.modeMeeting.classList.toggle("on", isMeeting);
      dom.modeMeeting.setAttribute("aria-pressed", String(isMeeting));
    }
    if (dom.turnPills) dom.turnPills.classList.toggle("hidden", !isMeeting);
    // 회의는 항상 뮤즈(agent-room)가 시작하므로 대상 선택은 숨긴다
    if (dom.targetSeg) {
      dom.targetSeg.classList.toggle("disabled", isMeeting);
      dom.targetSeg.classList.toggle("hidden", isMeeting);
    }
    [dom.targetMuse, dom.targetPickle].forEach(function (btn) {
      if (!btn) return;
      btn.disabled = isMeeting;
      btn.setAttribute("aria-disabled", String(isMeeting));
    });
    applyTurns();
    applyTarget();
    updateComposerText();
  }

  function applyTurns() {
    if (!dom.turnPills) return;
    Array.prototype.forEach.call(dom.turnPills.querySelectorAll(".pill"), function (btn) {
      var value = parseInt(btn.getAttribute("data-turns"), 10);
      var on = value === state.turns;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  function applyTarget() {
    if (dom.targetMuse) {
      dom.targetMuse.classList.toggle("on", state.target === "muse");
      dom.targetMuse.setAttribute("aria-pressed", String(state.target === "muse"));
    }
    if (dom.targetPickle) {
      dom.targetPickle.classList.toggle("on", state.target === "pickle");
      dom.targetPickle.setAttribute("aria-pressed", String(state.target === "pickle"));
    }
  }

  function updateComposerText() {
    if (!dom.input || !dom.hint) return;
    if (state.mode === "meeting") {
      dom.input.placeholder = "회의 주제를 적어 주세요";
      dom.hint.textContent = "🤝 " + state.turns + "턴 · 뮤즈부터 번갈아 (예: 12월 블로그 주제)";
    } else if (state.target === "pickle") {
      dom.input.placeholder = "피클에게 실행·자료·이메일을 시키세요";
      dom.hint.textContent = "💬 1회 질문 · 피클AI가 답해요";
    } else {
      dom.input.placeholder = "뮤즈에게 기획·아이디어를 물어보세요";
      dom.hint.textContent = "💬 1회 질문 · 메타 뮤즈가 답해요";
    }
  }

  function toggleCompact() {
    state.compact = !state.compact;
    if (dom.compactBtn) {
      dom.compactBtn.textContent = state.compact ? "↩️ 되돌리기" : "🧹 정리";
      dom.compactBtn.setAttribute("aria-pressed", String(state.compact));
      dom.compactBtn.title = state.compact
        ? "중계 배지를 다시 보여 줘요 (화면 표시만 바뀝니다)"
        : "중계 배지를 접어요 (화면 표시만 바뀝니다)";
    }
    renderAll();
    if (dom.roomStatus) {
      dom.roomStatus.textContent = state.compact ? "정리된 보기 · 화면에서만 숨겨요" : "마지막 확인 " + timeLabel() + " · 28초마다";
    }
    scrollToEnd(dom.roomThread);
  }

  function toast(message) {
    if (!dom.toast) return;
    dom.toast.textContent = String(message || "");
    dom.toast.classList.remove("hidden");
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      dom.toast.classList.add("hidden");
    }, TOAST_MS);
  }

  // ------------------------------------------------------------------
  // 이벤트
  // ------------------------------------------------------------------
  function bindEvents() {
    if (dom.tabCommand) {
      dom.tabCommand.addEventListener("click", function () {
        switchTab("command");
      });
    }
    if (dom.tabRoom) {
      dom.tabRoom.addEventListener("click", function () {
        switchTab("room");
      });
    }
    if (dom.modeSingle) {
      dom.modeSingle.addEventListener("click", function () {
        setMode("single");
      });
    }
    if (dom.modeMeeting) {
      dom.modeMeeting.addEventListener("click", function () {
        setMode("meeting");
      });
    }
    if (dom.turnPills) {
      dom.turnPills.addEventListener("click", function (event) {
        var btn = event.target && event.target.closest ? event.target.closest(".pill") : null;
        if (!btn) return;
        setTurns(parseInt(btn.getAttribute("data-turns"), 10));
      });
    }
    if (dom.targetSeg) {
      dom.targetSeg.addEventListener("click", function (event) {
        var btn = event.target && event.target.closest ? event.target.closest("[data-target]") : null;
        if (!btn || btn.disabled) return;
        setTarget(btn.getAttribute("data-target"));
      });
    }
    if (dom.sendBtn) {
      dom.sendBtn.addEventListener("click", function () {
        sendMessage();
      });
    }
    if (dom.input) {
      dom.input.addEventListener("input", autoGrow);
      dom.input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          sendMessage();
        }
      });
    }
    if (dom.logoutBtn) {
      dom.logoutBtn.addEventListener("click", function () {
        logout("");
      });
    }
    if (dom.compactBtn) {
      dom.compactBtn.addEventListener("click", toggleCompact);
    }
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      if (state.session) {
        if (state.tab === "command") refreshReplies();
        else refreshFeed();
      }
    });
  }

  function cacheDom() {
    dom.boot = $("boot");
    dom.loginView = $("login-view");
    dom.loginNote = $("login-note");
    dom.gsiHost = $("gsi-host");
    dom.appView = $("app-view");
    dom.who = $("who");
    dom.logoutBtn = $("logout-btn");
    dom.tabCommand = $("tab-command");
    dom.tabRoom = $("tab-room");
    dom.panelCommand = $("panel-command");
    dom.panelRoom = $("panel-room");
    dom.commandThread = $("command-thread");
    dom.roomThread = $("room-thread");
    dom.commandStatus = $("command-status");
    dom.roomStatus = $("room-status");
    dom.modeSingle = $("mode-single");
    dom.modeMeeting = $("mode-meeting");
    dom.turnPills = $("turn-pills");
    dom.targetSeg = $("target-seg");
    dom.targetMuse = $("target-muse");
    dom.targetPickle = $("target-pickle");
    dom.hint = $("composer-hint");
    dom.input = $("message-input");
    dom.sendBtn = $("send-btn");
    dom.compactBtn = $("compact-btn");
    dom.toast = $("toast");
  }

  function boot() {
    cacheDom();
    bindEvents();
    state.session = readSession();

    if (!configReady()) {
      showLogin();
      return;
    }
    if (state.session) {
      enterApp();
    } else {
      showLogin();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
