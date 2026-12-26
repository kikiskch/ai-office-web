/* AI 단톡방
 * - 방은 하나다. @로 부른 에이전트만 targets에 넣어 깨운다(크레딧 절약).
 * - @가 없으면 공지(mode:"notice")로 보낸다. 피드에만 남고 아무도 깨우지 않는다.
 * - @제미나이는 API로 연결하지 않는다. 유료 제미나이 앱에 붙여넣을
 *   이미지 프롬프트 카드를 이 기기에서만 만들어 준다.
 * - 세션 토큰은 sessionStorage에만 둔다. 401이면 즉시 로그아웃 화면으로.
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = "ai_office_session";
  var PROFILE_KEY = "ai_office_profile";
  var LOCAL_CARDS_KEY = "ai_office_gemini_cards";
  var POLL_MS = 25000;

  // @모두는 크레딧 절약을 위해 뮤즈·프롬·피클만 부른다. 챗지피티는 @챗지피티로 따로 부를 때만 답한다.
  var EVERYONE_ORDER = ["pickle", "muse", "prom"];
  var AGENT_ORDER = ["pickle", "prom", "chatgpt", "muse"];
  var AGENT_LABEL = { pickle: "피클", muse: "뮤즈", prom: "프롬", chatgpt: "챗지피티", gemini: "제미나이" };
  var AGENT_AVATAR = { pickle: "🥒", muse: "🎼", prom: "📸", chatgpt: "💬", gemini: "✨" };

  // @ 뒤에 올 수 있는 이름들. 긴 이름을 먼저 검사한다.
  var MENTION_ALIASES = [
    ["메타뮤즈", "muse"],
    ["챗지피티", "chatgpt"],
    ["챗GPT", "chatgpt"],
    ["chatgpt", "chatgpt"],
    ["제미나이", "gemini"],
    ["피클AI", "pickle"],
    ["뮤즈", "muse"],
    ["프롬", "prom"],
    ["피클", "pickle"],
    ["모두", "all"],
    ["all", "all"]
  ];
  var MENTION_MENU = [
    { text: "@뮤즈", key: "muse", note: "메인 비서" },
    { text: "@프롬", key: "prom", note: "인스타" },
    { text: "@피클", key: "pickle", note: "운영" },
    { text: "@챗지피티", key: "chatgpt", note: "전략·감사" },
    { text: "@제미나이", key: "gemini", note: "이미지 프롬프트 만들기(앱에서 직접)" },
    { text: "@모두", key: "all", note: "뮤즈·프롬·피클 전원 한 번씩" }
  ];

  var state = {
    feed: [],
    seenReplyAt: "",
    lastAckSent: {},
    tidy: false,
    timer: null,
    busy: false,
    localCards: readLocalCards()
  };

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
    return (CFG.API_BASE || "").replace(/\/+$/, "") + path;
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
    if (item.source === "pickle") return "pickle";
    if (item.source === "prom") return "prom";
    if (item.source === "chatgpt") return "chatgpt";
    return "muse";
  }

  // ---------------------------------------------------------------- @ 파싱
  function parseMentions(message) {
    var found = {};
    var unknown = [];
    var pattern = /(?:^|\s)@([^\s@,，.!?？:：;；()[\]{}"'“”‘’]+)/g;
    var match;
    while ((match = pattern.exec(message)) !== null) {
      var token = match[1];
      var hit = null;
      for (var i = 0; i < MENTION_ALIASES.length; i += 1) {
        if (token.indexOf(MENTION_ALIASES[i][0]) === 0) {
          hit = MENTION_ALIASES[i][1];
          break;
        }
      }
      if (hit) found[hit] = true;
      else unknown.push("@" + token);
    }
    var targets = found.all
      ? EVERYONE_ORDER.slice()
      : AGENT_ORDER.filter(function (key) {
          return found[key];
        });
    return { targets: targets, gemini: Boolean(found.gemini), unknown: unknown };
  }

  function geminiRequest(message) {
    return message
      .replace(/@제미나이/g, "")
      .replace(/@모두/g, "")
      .replace(/@(메타뮤즈|챗지피티|챗GPT|chatgpt|뮤즈|프롬|피클AI|피클)/g, "")
      .trim();
  }

  function buildImagePrompt(request) {
    return [
      "다음 설명대로 이미지를 생성해줘.",
      "",
      "[요청]",
      request,
      "",
      "[조건]",
      "- 요청한 장면, 인물, 분위기를 정확히 살려줘",
      "- 구도가 깔끔하고 주제가 한눈에 보이게 해줘",
      "- 글자, 로고, 워터마크는 넣지 마",
      "- 고해상도로 만들어줘"
    ].join("\n");
  }

  function readLocalCards() {
    try {
      var cards = JSON.parse(sessionStorage.getItem(LOCAL_CARDS_KEY) || "[]");
      return Array.isArray(cards) ? cards : [];
    } catch (err) {
      return [];
    }
  }

  function saveLocalCards() {
    try {
      sessionStorage.setItem(LOCAL_CARDS_KEY, JSON.stringify(state.localCards.slice(-20)));
    } catch (err) {
      /* 저장 실패해도 화면 표시는 유지 */
    }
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
    stopTimer();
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
      return response
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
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
        theme: "outline",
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
    $("me-name").textContent = profile().email || "";
    $("login-screen").hidden = true;
    $("app-screen").hidden = false;
    bindOnce();
    refreshFeed().then(renderChat);
    startTimer();
  }

  var bound = false;

  function bindOnce() {
    if (bound) return;
    bound = true;

    $("logout-btn").addEventListener("click", function () {
      logout("");
    });

    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (chip) {
      chip.addEventListener("click", function () {
        insertMention(chip.getAttribute("data-mention"));
      });
    });

    var input = $("message-input");
    input.addEventListener("input", paintMentionMenu);
    input.addEventListener("keydown", function (event) {
      if (event.key === "Escape") hideMentionMenu();
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send();
    });
    input.addEventListener("blur", function () {
      window.setTimeout(hideMentionMenu, 150);
    });

    $("send-btn").addEventListener("click", send);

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

    // 프롬프트 카드 복사 버튼 (동적 생성이라 위임)
    $("chat").addEventListener("click", function (event) {
      var button = event.target.closest ? event.target.closest("[data-copy-card]") : null;
      if (!button) return;
      var card = state.localCards[Number(button.getAttribute("data-copy-card"))];
      if (!card) return;
      copyText(card.prompt, button);
    });
  }

  function insertMention(text) {
    var input = $("message-input");
    var start = input.selectionStart || input.value.length;
    var before = input.value.slice(0, start);
    var after = input.value.slice(start);
    var prefix = before && !/\s$/.test(before) ? " " : "";
    input.value = before + prefix + text + after;
    input.focus();
    var pos = (before + prefix + text).length;
    input.setSelectionRange(pos, pos);
    hideMentionMenu();
  }

  function paintMentionMenu() {
    var input = $("message-input");
    var upto = input.value.slice(0, input.selectionStart || input.value.length);
    var match = upto.match(/@([^\s@]*)$/);
    var menu = $("mention-menu");
    if (!match) {
      hideMentionMenu();
      return;
    }
    var query = match[1];
    var items = MENTION_MENU.filter(function (item) {
      return item.text.slice(1).indexOf(query) === 0;
    });
    if (!items.length) {
      hideMentionMenu();
      return;
    }
    menu.innerHTML = "";
    items.forEach(function (item) {
      var button = el("button", "mention-item");
      button.type = "button";
      button.appendChild(el("span", "mention-name", item.text));
      button.appendChild(el("span", "mention-note", item.note));
      button.addEventListener("mousedown", function (event) {
        event.preventDefault();
        var value = input.value;
        var cursor = input.selectionStart || value.length;
        var head = value.slice(0, cursor).replace(/@[^\s@]*$/, item.text + " ");
        input.value = head + value.slice(cursor);
        input.focus();
        input.setSelectionRange(head.length, head.length);
        hideMentionMenu();
      });
      menu.appendChild(button);
    });
    menu.hidden = false;
  }

  function hideMentionMenu() {
    $("mention-menu").hidden = true;
  }

  function showHint(text, warn) {
    var node = $("composer-hint");
    node.textContent = text;
    node.classList.toggle("warn", Boolean(warn));
  }

  var DEFAULT_HINT =
    "@로 부른 사람만 답해요. @ 없이 말하면 공지로만 남아 아무도 깨우지 않아요. @모두는 뮤즈·프롬·피클 전원이 한 번씩 답하고, 챗지피티는 @챗지피티로 부를 때만 답합니다. " +
    "@제미나이는 서버로 보내지 않고, 유료 제미나이 앱에 붙여넣을 이미지 프롬프트를 만들어 드려요.";

  // ---------------------------------------------------------------- 전송
  function send() {
    var input = $("message-input");
    var message = input.value.trim();
    if (!message || state.busy) return;

    var parsed = parseMentions(message);

    if (parsed.unknown.length && !parsed.targets.length && !parsed.gemini) {
      showHint(
        parsed.unknown.join(", ") + " 는 없는 이름이에요. @뮤즈 @프롬 @피클 @챗지피티 @제미나이 @모두 중에서 불러 주세요.",
        true
      );
      return;
    }

    if (parsed.gemini) {
      var request = geminiRequest(message);
      if (!request) {
        showHint("@제미나이 뒤에 어떤 이미지를 만들지 적어 주세요.", true);
        return;
      }
      state.localCards.push({
        prompt: buildImagePrompt(request),
        request: request,
        created_at: new Date().toISOString()
      });
      saveLocalCards();
    }

    if (!parsed.targets.length && parsed.gemini) {
      // @제미나이만: 서버 전송 없이 프롬프트 카드만
      input.value = "";
      showHint("이미지 프롬프트를 만들었어요. 복사해서 유료 제미나이 앱에 붙여넣어 주세요.", false);
      renderChat(true);
      return;
    }

    state.busy = true;
    $("send-btn").disabled = true;
    $("send-btn").textContent = "보내는 중…";
    api("/api/muse-chat/send", {
      method: "POST",
      body: parsed.targets.length
        ? { message: message, targets: parsed.targets, meeting_turns: 1 }
        : { message: message, targets: [], mode: "notice" }
    })
      .then(function (data) {
        input.value = "";
        showHint(DEFAULT_HINT, false);
        var created = data.items && data.items.length ? data.items : [data.item];
        created.forEach(upsert);
        renderChat(true);
      })
      .catch(function (err) {
        if (err && err.message !== "unauthorized") {
          showHint("보내지 못했어요: " + err.message, true);
        }
      })
      .then(function () {
        state.busy = false;
        $("send-btn").disabled = false;
        $("send-btn").textContent = "보내기";
      });
  }

  function copyText(text, button) {
    function done() {
      button.textContent = "복사됐어요";
      window.setTimeout(function () {
        button.textContent = "프롬프트 복사";
      }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {
        fallbackCopy(text);
        done();
      });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  function fallbackCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch (err) {
      /* 복사 실패 시 카드 본문을 직접 선택할 수 있다 */
    }
    document.body.removeChild(area);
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
        state.feed.forEach(function (item) {
          if (item.replied_at && item.replied_at > state.seenReplyAt) {
            state.seenReplyAt = item.replied_at;
          }
        });
        var readText = "";
        if (data.reads) {
          var seen = AGENT_ORDER.filter(function (key) {
            return data.reads[key] && data.reads[key].checked_at;
          }).map(function (key) {
            return AGENT_LABEL[key] + " " + timeLabel(data.reads[key].checked_at) + " 확인";
          });
          if (seen.length) readText = " · " + seen.join(" · ");
        }
        $("room-status").textContent =
          "동기화 " + timeLabel(data.server_time || new Date().toISOString()) + readText;
      })
      .catch(function () {
        /* 401은 api()에서 이미 처리 */
      });
  }

  function startTimer() {
    stopTimer();
    state.timer = setInterval(function () {
      refreshFeed().then(function () {
        renderChat(false);
      });
    }, POLL_MS);
  }

  function stopTimer() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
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
  function bubbleRow(who, text, turnLabel, topic) {
    var row = el("div", "row" + (who === "me" ? " right" : ""));
    var avatar = el("div", "avatar " + who, who === "me" ? "나" : AGENT_AVATAR[who]);
    var wrap = el("div", "bubble-wrap");
    var name = who === "me" ? profile().name || "나" : AGENT_LABEL[who];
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
      "회의 " +
      item.turn_index +
      "/" +
      item.max_turns +
      " · " +
      AGENT_LABEL[who] +
      (done ? " 답변 완료" : "에게 전달 중");
    row.appendChild(el("div", "badge" + (done ? " done" : ""), text));
    return row;
  }

  function geminiCard(card, index) {
    var row = el("div", "row");
    row.appendChild(el("div", "avatar gemini", AGENT_AVATAR.gemini));
    var wrap = el("div", "bubble-wrap wide");
    wrap.appendChild(el("div", "name-tag", "제미나이 · 이 기기에서만 보이는 프롬프트 카드"));
    var box = el("div", "prompt-card");
    box.appendChild(el("p", "prompt-request", card.request));
    box.appendChild(el("pre", "prompt-body", card.prompt));
    var button = el("button", "copy-btn", "프롬프트 복사");
    button.type = "button";
    button.setAttribute("data-copy-card", String(index));
    box.appendChild(button);
    box.appendChild(
      el("p", "prompt-note", "복사해서 유료 제미나이 앱에 붙여넣으면 이미지를 뽑을 수 있어요. 서버로 전송되지 않았어요.")
    );
    wrap.appendChild(box);
    row.appendChild(wrap);
    return row;
  }

  function renderChat(forceBottom) {
    var chat = $("chat");
    var nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
    chat.innerHTML = "";

    if (!state.feed.length && !state.localCards.length) {
      chat.appendChild(
        el("p", "empty", "대화가 비어 있어요. @뮤즈 처럼 불러서 첫 메시지를 보내 보세요.")
      );
      return;
    }

    if (state.tidy) {
      renderTidy(chat);
    } else {
      renderFeed(chat);
    }

    state.localCards.forEach(function (card, index) {
      chat.appendChild(geminiCard(card, index));
    });

    if (forceBottom || nearBottom) chat.scrollTop = chat.scrollHeight;
  }

  function renderFeed(chat) {
    var batchSize = batchSizes();
    var seenBatch = {};
    var toAck = [];

    state.feed.forEach(function (item) {
      var parsed = stripHeader(item.message);
      var isMeeting = Boolean(item.meeting_id);
      var isRelay = isMeeting && Number(item.turn_index) >= 2;
      var grouped = !isMeeting && item.batch_id && batchSize[item.batch_id] > 1;
      var alreadyShown = grouped && seenBatch[item.batch_id];
      if (grouped) seenBatch[item.batch_id] = true;

      if (!alreadyShown) {
        if (isRelay) {
          chat.appendChild(badgeRow(item));
        } else {
          var text = parsed.turn ? parsed.body || parsed.topic : item.message;
          var topicLine = parsed.turn ? parsed.topic : "";
          if (topicLine && text.indexOf(topicLine) === 0) topicLine = "";
          var turnLabel =
            item.status === "notice"
              ? "공지 · 아무도 깨우지 않음"
              : isMeeting
            ? "자동 회의 " + item.turn_index + "/" + item.max_turns
            : grouped
              ? "함께 보냄 · " + batchSize[item.batch_id] + "명"
              : "";
          chat.appendChild(bubbleRow("me", text, turnLabel, topicLine));
        }
      }

      if (item.status === "done" && item.reply) {
        chat.appendChild(bubbleRow(speakerOf(item), item.reply, "", ""));
        if (!item.acked) toAck.push(item.id);
      } else if (item.status !== "done") {
        chat.appendChild(
          el("div", "waiting", AGENT_LABEL[speakerOf(item)] + "의 답변을 기다려요")
        );
      }
    });

    if (toAck.length) ackItems(toAck);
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
              "me",
              item.message,
              grouped ? "함께 보냄 · " + batchSize[item.batch_id] + "명" : "",
              ""
            )
          );
        }
        if (item.batch_id) seenBatch[item.batch_id] = true;
        if (item.reply) chat.appendChild(bubbleRow(speakerOf(item), item.reply, "", ""));
        return;
      }
      var list = meetings[entry.id];
      var answered = list.filter(function (i) {
        return i.status === "done";
      }).length;
      var topic = stripHeader(list[0].message).topic || list[0].topic || "자동 회의";
      var last = list[list.length - 1];
      var box = el("div", "meeting-summary");
      box.appendChild(
        el(
          "div",
          "summary-title",
          topic +
            " · " +
            answered +
            "/" +
            list[0].max_turns +
            "턴 진행" +
            (last.status === "pending" ? " (진행 중)" : " (종료)")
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
    logout: logout,
    initGoogle: initGoogle,
    upsert: upsert,
    parseMentions: parseMentions,
    buildImagePrompt: buildImagePrompt
  };
})();
