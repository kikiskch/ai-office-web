/* AI 비서실 대시보드
 * - 세션 토큰은 sessionStorage에만 둔다. 401이면 즉시 로그아웃 화면으로.
 * - 비밀값은 이 파일에 없다. 클라이언트 ID만 config.js에 둔다.
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = "ai_office_session";
  var PROFILE_KEY = "ai_office_profile";
  var MODE_KEY = "ai_office_mode";
  var TURNS_KEY = "ai_office_turns";
  var AGENTS_KEY = "ai_office_agents";
  var ORDER_POLL_MS = 25000; // 지시 탭: 25초
  var ROOM_POLL_MS = 28000; // 채팅방: 28초

  var AGENT_ORDER = ["pickle", "muse", "prom"];
  var AGENT_LABEL = { pickle: "피클AI", muse: "메타 뮤즈", prom: "프롬" };
  var AGENT_AVATAR = { pickle: "🥒", muse: "🎼", prom: "📸" };

  var state = {
    feed: [], // created_at 오름차순
    seenReplyAt: "", // /replies?since 커서
    lastAckSent: {}, // id -> true (ack 중복 전송 방지)
    mode: "single", // "single" | "meeting"
    turns: 4,
    agents: ["pickle", "muse"], // 고른 대상(화면 칩 순서 유지)
    tidy: false,
    orderTimer: null,
    roomTimer: null,
    busy: false
  };

  // ---------------------------------------------------------------- utils
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function apiUrl(path) {
    var base = (CFG.API_BASE || "").replace(/\/+$/, "");
    return base + path;
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    var h = date.getHours();
    var m = date.getMinutes();
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
  }

  function stripHeader(message) {
    var text = String(message || "");
    var match = text.match(/^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*([^\n]*)\n?/);
    if (!match) return { body: text, turn: null, max: null, topic: "" };
    var rest = text.slice(match[0].length).trim();
    var cut = rest.indexOf("직전 답변 ·");
    if (cut >= 0) rest = rest.slice(0, cut).trim();
    return {
      body: rest,
      turn: Number(match[1]),
      max: Number(match[2]),
      topic: (match[3] || "").replace(/[:：]\s*$/, "").trim()
    };
  }

  function speakerOf(item) {
    // 답하는 쪽: source가 web/agent-room이면 메타 뮤즈, pickle이면 피클, prom이면 프롬
    if (item.source === "pickle") return "pickle";
    if (item.source === "prom") return "prom";
    return "muse";
  }

  function agentName(key) {
    return AGENT_LABEL[key] || key;
  }

  function agentList() {
    return state.agents.map(agentName).join(" · ");
  }

  // ---------------------------------------------------------------- api
  function sessionToken() {
    return sessionStorage.getItem(SESSION_KEY) || "";
  }

  function profile() {
    try {
      return JSON.parse(sessionStorage.getItem(PROFILE_KEY) || "{}");
    } catch (err) {
      return {};
    }
  }

  function logout(message) {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(PROFILE_KEY);
    stopTimers();
    $("app-screen").hidden = true;
    $("login-screen").hidden = false;
    if (message) showLoginError(message);
  }

  function showLoginError(message) {
    var node = $("login-error");
    node.textContent = message || "";
    node.hidden = !message;
  }

  function api(path, options) {
    options = options || {};
    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.auth !== false) {
      var token = sessionToken();
      if (token) headers.Authorization = "Bearer " + token;
    }
    return fetch(apiUrl(path), {
      method: options.method || "GET",
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store"
    }).then(function (response) {
      if (response.status === 401) {
        logout("세션이 만료되었습니다. 다시 로그인해 주세요.");
        throw new Error("unauthorized");
      }
      return response.json().catch(function () {
        return {};
      }).then(function (data) {
        if (!response.ok) {
          var err = new Error((data && data.detail) || "요청 실패 (" + response.status + ")");
          err.status = response.status;
          throw err;
        }
        return data;
      });
    });
  }

  // ---------------------------------------------------------------- 로그인
  function initGoogle() {
    if (!CFG.GOOGLE_CLIENT_ID) {
      showLoginError("config.js의 GOOGLE_CLIENT_ID를 채워 주세요.");
      return;
    }
    var script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = function () {
      if (!window.google || !window.google.accounts) {
        showLoginError("구글 로그인을 불러오지 못했어요. 잠시 후 새로고침해 주세요.");
        return;
      }
      google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: onCredential,
        auto_select: false
      });
      google.accounts.id.renderButton($("google-button"), {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        locale: "ko"
      });
    };
    script.onerror = function () {
      showLoginError("구글 로그인 스크립트를 불러오지 못했어요.");
    };
    document.head.appendChild(script);
  }

  function onCredential(response) {
    showLoginError("");
    api("/api/auth/google", {
      method: "POST",
      auth: false,
      body: { id_token: response.credential }
    })
      .then(function (data) {
        sessionStorage.setItem(SESSION_KEY, data.token);
        sessionStorage.setItem(
          PROFILE_KEY,
          JSON.stringify({ email: data.email, name: data.name || "" })
        );
        enterApp();
      })
      .catch(function (err) {
        showLoginError(
          err && err.status === 403
            ? "허용된 계정이 아니에요. ALLOWED_EMAILS를 확인해 주세요."
            : "로그인에 실패했어요. 잠시 후 다시 시도해 주세요."
        );
      });
  }

  // ---------------------------------------------------------------- 앱 진입
  function enterApp() {
    var me = profile();
    $("me-name").textContent = me.email || "";
    $("login-screen").hidden = true;
    $("app-screen").hidden = false;
    restoreComposer();
    bindOnce();
    refreshFeed().then(function () {
      renderOrders();
      renderChat();
    });
    startTimers();
  }

  function restoreComposer() {
    var mode = sessionStorage.getItem(MODE_KEY);
    var turns = Number(sessionStorage.getItem(TURNS_KEY) || "4");
    state.mode = mode === "meeting" ? "meeting" : "single";
    state.turns = [4, 6, 8].indexOf(turns) >= 0 ? turns : 4;
    state.agents = readAgents();
    paintMode();
  }

  function readAgents() {
    var saved = [];
    try {
      saved = JSON.parse(sessionStorage.getItem(AGENTS_KEY) || "[]") || [];
    } catch (err) {
      saved = [];
    }
    var chosen = AGENT_ORDER.filter(function (key) {
      return saved.indexOf(key) >= 0;
    });
    return chosen.length ? chosen : ["pickle", "muse"];
  }

  function saveAgents() {
    sessionStorage.setItem(AGENTS_KEY, JSON.stringify(state.agents));
  }

  var bound = false;

  function bindOnce() {
    if (bound) return;
    bound = true;

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (tab) {
      tab.addEventListener("click", function () {
        switchTab(tab.getAttribute("data-tab"));
      });
    });

    $("logout-btn").addEventListener("click", function () {
      logout("");
    });

    $("mode-single").addEventListener("click", function () {
      state.mode = "single";
      sessionStorage.setItem(MODE_KEY, "single");
      paintMode();
    });

    $("mode-meeting").addEventListener("click", function () {
      state.mode = "meeting";
      sessionStorage.setItem(MODE_KEY, "meeting");
      paintMode();
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      pill.addEventListener("click", function () {
        state.turns = Number(pill.getAttribute("data-turns")) || 4;
        sessionStorage.setItem(TURNS_KEY, String(state.turns));
        paintMode();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (chip) {
      chip.addEventListener("click", function () {
        var key = chip.getAttribute("data-agent");
        var index = state.agents.indexOf(key);
        if (index >= 0) {
          if (state.agents.length === 1) {
            showHint("대상은 1명 이상 골라 주세요.");
            return;
          }
          state.agents.splice(index, 1);
        } else {
          var next = state.agents.concat([key]);
          // 누르는 순서와 상관없이 화면 칩 순서(피클 → 뮤즈 → 프롬)로 정리
          state.agents = AGENT_ORDER.filter(function (agent) {
            return next.indexOf(agent) >= 0;
          });
        }
        saveAgents();
        paintMode();
      });
    });

    $("send-btn").addEventListener("click", send);
    $("message-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send();
    });

    $("tidy-btn").addEventListener("click", function () {
      state.tidy = true;
      $("tidy-btn").disabled = true;
      $("untidy-btn").disabled = false;
      renderChat();
    });
    $("untidy-btn").addEventListener("click", function () {
      state.tidy = false;
      $("tidy-btn").disabled = false;
      $("untidy-btn").disabled = true;
      renderChat();
    });
  }

  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (tab) {
      tab.classList.toggle("active", tab.getAttribute("data-tab") === name);
    });
    $("tab-orders").hidden = name !== "orders";
    $("tab-room").hidden = name !== "room";
    if (name === "room") {
      refreshFeed().then(renderChat);
    } else {
      renderOrders();
    }
  }

  function paintMode() {
    var meeting = state.mode === "meeting";
    $("mode-single").classList.toggle("active", !meeting);
    $("mode-meeting").classList.toggle("active", meeting);
    $("turn-pills").hidden = !meeting;
    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      pill.classList.toggle(
        "active",
        Number(pill.getAttribute("data-turns")) === state.turns
      );
    });
    paintAgents();

    var input = $("message-input");
    if (meeting) {
      if (state.agents.length >= 2) {
        input.placeholder =
          "회의 주제를 적어 주세요 · " +
          agentList() +
          " " +
          state.turns +
          "턴 (마지막 답변에서 끝납니다)";
        showHint("");
      } else {
        input.placeholder = "회의 주제를 적어 주세요 · 기본(피클AI + 메타 뮤즈)으로 진행";
        showHint(
          "자동 회의는 대상 2명 이상을 고르면 그 멤버끼리 돌아요. 지금은 " +
            agentName(state.agents[0]) +
            " 1명만 골라서 기본(피클AI + 메타 뮤즈)으로 진행합니다."
        );
      }
    } else {
      input.placeholder =
        state.agents.length >= 2
          ? agentList() + "에게 함께 물어보세요"
          : agentName(state.agents[0]) + "에게 확인할 일을 적어 주세요";
      showHint("");
    }
  }

  function paintAgents() {
    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (chip) {
      var on = state.agents.indexOf(chip.getAttribute("data-agent")) >= 0;
      chip.classList.toggle("active", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function showHint(text) {
    var node = $("composer-hint");
    node.textContent = text || "";
    node.hidden = !text;
  }

  // ---------------------------------------------------------------- 전송
  function send() {
    var input = $("message-input");
    var message = input.value.trim();
    if (!message || state.busy) return;

    var payload = { message: message, targets: state.agents.slice() };
    if (state.mode === "meeting") {
      payload.meeting_turns = state.turns;
      // 1명만 골랐으면 대상을 보내지 않는다(서버가 기본 피클+뮤즈로 회의)
      if (state.agents.length < 2) delete payload.targets;
    } else {
      payload.meeting_turns = 1;
    }

    state.busy = true;
    $("send-btn").disabled = true;
    $("send-btn").textContent = "보내는 중…";
    api("/api/muse-chat/send", { method: "POST", body: payload })
      .then(function (data) {
        input.value = "";
        var created = data.items && data.items.length ? data.items : [data.item];
        created.forEach(upsert);
        renderOrders();
        renderChat();
      })
      .catch(function (err) {
        if (err && err.message !== "unauthorized") {
          window.alert("보내지 못했어요: " + err.message);
        }
      })
      .then(function () {
        state.busy = false;
        $("send-btn").disabled = false;
        $("send-btn").textContent = "보내기";
      });
  }

  // ---------------------------------------------------------------- 데이터
  function upsert(item) {
    if (!item || !item.id) return;
    var found = false;
    for (var i = 0; i < state.feed.length; i += 1) {
      if (state.feed[i].id === item.id) {
        state.feed[i] = item;
        found = true;
        break;
      }
    }
    if (!found) state.feed.push(item);
    state.feed.sort(function (a, b) {
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
    if (item.replied_at && item.replied_at > state.seenReplyAt) {
      state.seenReplyAt = item.replied_at;
    }
  }

  function refreshFeed() {
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.feed = (data.items || []).slice();
        (data.items || []).forEach(function (item) {
          if (item.replied_at && item.replied_at > state.seenReplyAt) {
            state.seenReplyAt = item.replied_at;
          }
        });
        $("room-status").textContent = "동기화 " + timeLabel(data.server_time || new Date().toISOString());
        $("orders-status").textContent = "동기화 " + timeLabel(data.server_time || new Date().toISOString());
      })
      .catch(function () {
        /* 401은 api()에서 이미 처리 */
      });
  }

  function pollReplies() {
    var path = "/api/muse-chat/replies?limit=50";
    if (state.seenReplyAt) path += "&since=" + encodeURIComponent(state.seenReplyAt);
    return api(path)
      .then(function (data) {
        (data.items || []).forEach(upsert);
        $("orders-status").textContent = "동기화 " + timeLabel(new Date().toISOString());
        renderOrders();
        renderChat();
      })
      .catch(function () {});
  }

  function startTimers() {
    stopTimers();
    state.orderTimer = setInterval(pollReplies, ORDER_POLL_MS);
    state.roomTimer = setInterval(function () {
      refreshFeed().then(renderChat);
    }, ROOM_POLL_MS);
  }

  function stopTimers() {
    if (state.orderTimer) clearInterval(state.orderTimer);
    if (state.roomTimer) clearInterval(state.roomTimer);
    state.orderTimer = null;
    state.roomTimer = null;
  }

  // ---------------------------------------------------------------- 지시 탭
  function renderOrders() {
    var list = $("order-list");
    list.innerHTML = "";
    var orders = state.feed.filter(function (item) {
      return !item.meeting_id;
    });
    orders.sort(function (a, b) {
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });

    if (!orders.length) {
      var empty = el("li", "empty", "아직 지시가 없어요. 아래에서 첫 지시를 보내 보세요.");
      list.appendChild(empty);
      return;
    }

    var toAck = [];
    orders.forEach(function (item) {
      var card = el("li", "order");
      var top = el("div", "order-top");
      var who = speakerOf(item);
      top.appendChild(el("span", "order-target " + who, AGENT_LABEL[who]));
      top.appendChild(el("span", "order-time", timeLabel(item.created_at)));
      card.appendChild(top);
      card.appendChild(el("p", "order-question", item.message));

      if (item.status === "done" && item.reply) {
        var reply = el("p", "order-reply" + (who === "muse" ? " muse" : ""));
        reply.textContent = item.reply;
        card.appendChild(reply);
        if (!item.acked) toAck.push(item.id);
      } else {
        card.appendChild(
          el("p", "order-wait", "⏳ " + AGENT_LABEL[who] + "의 답변을 기다리고 있어요")
        );
      }
      list.appendChild(card);
    });

    if (toAck.length) ackItems(toAck);
  }

  function ackItems(ids) {
    var fresh = ids.filter(function (id) {
      return !state.lastAckSent[id];
    });
    if (!fresh.length) return;
    fresh.forEach(function (id) {
      state.lastAckSent[id] = true;
    });
    api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } })
      .then(function () {
        fresh.forEach(function (id) {
          state.feed.forEach(function (item) {
            if (item.id === id) item.acked = true;
          });
        });
      })
      .catch(function () {
        fresh.forEach(function (id) {
          delete state.lastAckSent[id];
        });
      });
  }

  // ---------------------------------------------------------------- 채팅방
  function bubbleRow(item, who, text, turnLabel, topic) {
    var row = el("div", "row" + (who === "me" ? " right" : ""));
    var avatar = el("div", "avatar " + who, who === "me" ? "나" : AGENT_AVATAR[who]);
    var wrap = el("div", "bubble-wrap");
    var name = who === "me" ? (profile().name || "나") : AGENT_LABEL[who];
    wrap.appendChild(el("div", "name-tag", name));
    var bubble = el("div", "bubble " + who);
    if (turnLabel) bubble.appendChild(el("span", "turn-chip", turnLabel));
    if (topic && topic !== text) bubble.appendChild(el("span", "topic", "주제 · " + topic));
    bubble.appendChild(document.createTextNode(text));
    wrap.appendChild(bubble);
    row.appendChild(avatar);
    row.appendChild(wrap);
    return row;
  }

  function badgeRow(item) {
    var row = el("div", "badge-row");
    var done = item.status === "done";
    var who = speakerOf(item);
    var text =
      "🤝 회의 " +
      item.turn_index +
      "/" +
      item.max_turns +
      " · " +
      AGENT_LABEL[who] +
      (done ? " 답변 완료" : "에게 전달 중");
    var badge = el("div", "badge" + (done ? " done" : ""), text);
    row.appendChild(badge);
    return row;
  }

  function renderChat() {
    var chat = $("chat");
    var scrollBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
    chat.innerHTML = "";

    if (!state.feed.length) {
      chat.appendChild(el("p", "empty", "대화가 비어 있어요. 지시 탭에서 첫 메시지를 보내 보세요."));
      return;
    }

    if (state.tidy) {
      renderTidy(chat);
      if (scrollBottom) chat.scrollTop = chat.scrollHeight;
      return;
    }

    var batchSize = batchSizes();
    var seenBatch = {};

    state.feed.forEach(function (item) {
      var parsed = stripHeader(item.message);
      var isMeeting = Boolean(item.meeting_id);
      var isRelay = isMeeting && Number(item.turn_index) >= 2;
      // 여러 명에게 함께 보낸 1회 질문: 질문 말풍선은 한 번만 그리고 답변만 각자 붙인다
      var grouped = !isMeeting && item.batch_id && batchSize[item.batch_id] > 1;
      var alreadyShown = grouped && seenBatch[item.batch_id];
      if (grouped) seenBatch[item.batch_id] = true;

      if (!alreadyShown) {
        if (isRelay) {
          chat.appendChild(badgeRow(item));
        } else {
          var text = parsed.turn ? parsed.body || parsed.topic : item.message;
          var topicLine = parsed.turn ? parsed.topic : "";
          if (topicLine && text.indexOf(topicLine) === 0) topicLine = ""; // 본문이 이미 주제로 시작하면 중복 표시하지 않음
          var turnLabel = isMeeting
            ? "자동 회의 " + item.turn_index + "/" + item.max_turns
            : grouped
              ? "함께 보냄 · " + batchSize[item.batch_id] + "명"
              : "";
          chat.appendChild(bubbleRow(item, "me", text, turnLabel, topicLine));
        }
      }

      if (item.status === "done" && item.reply) {
        chat.appendChild(bubbleRow(item, speakerOf(item), item.reply, "", ""));
      } else {
        var wait = el(
          "div",
          "waiting",
          "⏳ " + AGENT_LABEL[speakerOf(item)] + "의 다음 답변을 기다려요"
        );
        chat.appendChild(wait);
      }
    });

    if (scrollBottom) chat.scrollTop = chat.scrollHeight;
  }

  function batchSizes() {
    var size = {};
    state.feed.forEach(function (item) {
      if (item.batch_id) size[item.batch_id] = (size[item.batch_id] || 0) + 1;
    });
    return size;
  }

  function renderTidy(chat) {
    var meetings = {};
    var order = [];
    var batchSize = batchSizes();
    var seenBatch = {};
    state.feed.forEach(function (item) {
      if (!item.meeting_id) {
        order.push({ type: "item", item: item });
        return;
      }
      if (!meetings[item.meeting_id]) {
        meetings[item.meeting_id] = [];
        order.push({ type: "meeting", id: item.meeting_id, ts: item.created_at });
      }
      meetings[item.meeting_id].push(item);
    });
    order.sort(function (a, b) {
      var ta = a.type === "meeting" ? a.ts : a.item.created_at;
      var tb = b.type === "meeting" ? b.ts : b.item.created_at;
      return String(ta || "").localeCompare(String(tb || ""));
    });

    order.forEach(function (entry) {
      if (entry.type === "item") {
        var item = entry.item;
        var grouped = item.batch_id && batchSize[item.batch_id] > 1;
        if (!grouped || !seenBatch[item.batch_id]) {
          chat.appendChild(
            bubbleRow(
              item,
              "me",
              item.message,
              grouped ? "함께 보냄 · " + batchSize[item.batch_id] + "명" : "",
              ""
            )
          );
        }
        if (item.batch_id) seenBatch[item.batch_id] = true;
        if (item.reply) chat.appendChild(bubbleRow(item, speakerOf(item), item.reply, "", ""));
        return;
      }
      var list = meetings[entry.id];
      var answered = list.filter(function (i) {
        return i.status === "done";
      }).length;
      var topic = stripHeader(list[0].message).topic || list[0].topic || "자동 회의";
      var last = list[list.length - 1];
      var box = el("div", "meeting-summary");
      var statusText = answered + "/" + list[0].max_turns + "턴 진행";
      box.appendChild(
        el(
          "div",
          "summary-title",
          "🤝 " + topic + " · " + statusText + (last.status === "pending" ? " (진행 중)" : " (종료)")
        )
      );
      var latest = null;
      for (var i = list.length - 1; i >= 0; i -= 1) {
        if (list[i].reply) {
          latest = list[i];
          break;
        }
      }
      if (latest) {
        box.appendChild(
          el(
            "div",
            "summary-body",
            AGENT_LABEL[speakerOf(latest)] + ": " + String(latest.reply).slice(0, 140)
          )
        );
      }
      chat.appendChild(box);
    });
  }

  // ---------------------------------------------------------------- 시작

  if (sessionToken()) {
    api("/api/auth/session")
      .then(function () {
        enterApp();
      })
      .catch(function () {
        /* 401이면 logout()이 처리 */
      });
  } else {
    initGoogle();
  }

  // 디버깅·미리보기용(비밀값 없음)
  window.OfficeApp = {
    state: state,
    enterApp: enterApp,
    renderChat: renderChat,
    renderOrders: renderOrders,
    logout: logout,
    initGoogle: initGoogle,
    upsert: upsert
  };
})();
