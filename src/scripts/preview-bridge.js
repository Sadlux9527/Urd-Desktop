// C2 预览桥接脚本（由 vite-wrapper 的 transformIndexHtml 注入，不修改用户项目文件）。
// 安全边界：
// 1. 启动后保持静默，不向任何父窗口广播；只有收到来自 tauri://localhost 父窗口的握手消息（含随机 nonce）后才激活。
// 2. 激活后所有 postMessage 均固定目标 origin = "tauri://localhost"，绝不使用 "*"，并携带本次文档的 nonce 与 docId。
// 3. 自用放宽（12-01）：除了上报地址/标题、控制台、文字、元素坐标，也替 c2-preview 点击、填表、执行 JS、滚动到元素。
//    这些请求同样只接受 tauri://localhost 父窗口、且 nonce 一致。
(function () {
  if (window.__c2PreviewBridge || window.parent === window) return;
  var TRUSTED_PARENT = "tauri://localhost";
  try {
    if (
      window.location.ancestorOrigins &&
      window.location.ancestorOrigins.length > 0 &&
      window.location.ancestorOrigins[0] !== TRUSTED_PARENT
    ) {
      return;
    }
  } catch (_) {}
  window.__c2PreviewBridge = true;

  var parentOrigin = null;
  var sessionNonce = "";
  var docId = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  var earlyConsole = [];
  var MAX_EARLY = 80;

  function post(msg) {
    if (!parentOrigin || !sessionNonce) return;
    try {
      msg.nonce = sessionNonce;
      msg.docId = docId;
      window.parent.postMessage(msg, parentOrigin);
    } catch (_) {}
  }

  function safeStr(v, depth) {
    if (depth === void 0) depth = 0;
    if (v === null) return "null";
    if (v === undefined) return "undefined";
    var t = typeof v;
    if (t === "string") return v;
    if (t === "number" || t === "boolean" || t === "bigint") return String(v);
    if (t === "symbol") return v.toString();
    if (t === "function") return "[Function " + (v.name || "anonymous") + "]";
    if (v instanceof Error) return (v.name || "Error") + ": " + (v.message || "") + (v.stack ? "\n" + v.stack : "");
    if (depth > 2) return Object.prototype.toString.call(v);
    try {
      if (Array.isArray(v))
        return (
          "[" +
          v
            .slice(0, 20)
            .map(function (x) {
              return safeStr(x, depth + 1);
            })
            .join(", ") +
          (v.length > 20 ? ", …" : "") +
          "]"
        );
      return JSON.stringify(v);
    } catch (_) {
      return String(v);
    }
  }

  function parseStackSource(stack) {
    if (!stack || typeof stack !== "string") return "";
    var lines = stack.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l || l.indexOf("__c2PreviewBridge") >= 0 || l.indexOf("c2-preview-bridge") >= 0) continue;
      var m = l.match(/(?:https?:\/\/[^\s)]+|\/[^\s)]+):\d+:\d+/);
      if (m) return m[0];
    }
    return "";
  }

  function emitConsole(level, kind, text, source) {
    var entry = {
      level: level,
      kind: kind,
      text: String(text || "").slice(0, 2000),
      source: String(source || "").slice(0, 300),
      time: Date.now(),
    };
    if (parentOrigin && sessionNonce) {
      post({ c2pv: "console", entry: entry });
    } else {
      earlyConsole.push(entry);
      if (earlyConsole.length > MAX_EARLY) earlyConsole.shift();
    }
  }

  // ---- 控制台 error / warn ----
  ["error", "warn"].forEach(function (level) {
    var orig = console[level];
    if (typeof orig !== "function") return;
    console[level] = function () {
      try {
        var args = Array.prototype.slice.call(arguments);
        var text = args
          .map(function (a) {
            return safeStr(a, 0);
          })
          .join(" ");
        var errArg = args.find(function (a) {
          return a instanceof Error && a.stack;
        });
        var src = errArg ? parseStackSource(errArg.stack) : parseStackSource(new Error().stack || "");
        emitConsole(level, "console", text, src);
      } catch (_) {}
      return orig.apply(console, arguments);
    };
  });

  // ---- 未捕获异常 + 资源加载失败 ----
  window.addEventListener(
    "error",
    function (e) {
      try {
        if (e && e.target && e.target !== window && !(e instanceof ErrorEvent)) {
          var el = e.target;
          var u = el.currentSrc || el.src || el.href || "";
          if (u) emitConsole("error", "resource", "资源加载失败：" + (el.tagName || "").toLowerCase() + " " + u, u);
          return;
        }
        var src = e.filename
          ? e.filename + ":" + (e.lineno || 0) + ":" + (e.colno || 0)
          : parseStackSource(e.error && e.error.stack);
        emitConsole("error", "exception", e.message || safeStr(e.error || "Uncaught error"), src);
      } catch (_) {}
    },
    true,
  );

  window.addEventListener("unhandledrejection", function (e) {
    try {
      var reason = e ? e.reason : "";
      var src = reason && reason.stack ? parseStackSource(reason.stack) : "";
      emitConsole("error", "rejection", "Unhandled rejection: " + safeStr(reason, 0), src);
    } catch (_) {}
  });

  // ---- 失败的 fetch / XHR 请求 ----
  if (typeof window.fetch === "function") {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || String(input);
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      return origFetch(input, init).then(
        function (res) {
          if (!res.ok)
            emitConsole(
              "error",
              "network",
              method + " " + url + " -> " + res.status + " " + (res.statusText || ""),
              url,
            );
          return res;
        },
        function (err) {
          emitConsole("error", "network", method + " " + url + " -> 请求失败：" + safeStr(err, 0), url);
          throw err;
        },
      );
    };
  }

  if (typeof window.XMLHttpRequest === "function") {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__c2m = String(method || "GET").toUpperCase();
      this.__c2u = String(url || "");
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var self = this;
      this.addEventListener("load", function () {
        if (self.status >= 400)
          emitConsole(
            "error",
            "network",
            (self.__c2m || "XHR") + " " + (self.__c2u || "") + " -> " + self.status,
            self.__c2u || "",
          );
      });
      this.addEventListener("error", function () {
        emitConsole(
          "error",
          "network",
          (self.__c2m || "XHR") + " " + (self.__c2u || "") + " -> 网络错误",
          self.__c2u || "",
        );
      });
      return origSend.apply(this, arguments);
    };
  }

  // ---- 地址与标题上报（仅在握手认证后才发） ----
  var lastUrl = "",
    lastTitle = "";
  var infoHooked = false;
  function reportInfo(force) {
    if (!parentOrigin || !sessionNonce) return;
    var u = location.href,
      t = document.title || "";
    if (!force && u === lastUrl && t === lastTitle) return;
    lastUrl = u;
    lastTitle = t;
    post({ c2pv: "info", url: u, title: t });
  }
  function hookInfoWatchers() {
    if (infoHooked) return;
    infoHooked = true;
    ["pushState", "replaceState"].forEach(function (fn) {
      var orig = history[fn];
      if (typeof orig !== "function") return;
      history[fn] = function () {
        var r = orig.apply(history, arguments);
        reportInfo(false);
        return r;
      };
    });
    window.addEventListener("popstate", function () {
      reportInfo(false);
    });
    window.addEventListener("hashchange", function () {
      reportInfo(false);
    });
    window.addEventListener("pagehide", function () {
      post({ c2pv: "unload" });
    });
    var watchTitle = function () {
      var titleEl = document.querySelector("title");
      if (titleEl && typeof MutationObserver === "function") {
        new MutationObserver(function () {
          reportInfo(false);
        }).observe(titleEl, { childList: true, characterData: true, subtree: true });
      }
      reportInfo(true);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchTitle, { once: true });
    else watchTitle();
  }

  // ---- 点选高亮框 ----
  var hl = null;
  function ensureHl() {
    if (hl && hl.isConnected) return hl;
    hl = document.createElement("div");
    hl.id = "__c2_pick_hl";
    hl.style.cssText = [
      "position:fixed",
      "pointer-events:none",
      "z-index:2147483647",
      "border:2px solid #d97757",
      "background:rgba(217,119,87,0.12)",
      "border-radius:3px",
      "box-sizing:border-box",
      "display:none",
      "transition:none",
    ].join(";");
    (document.body || document.documentElement).appendChild(hl);
    return hl;
  }
  function hideHl() {
    if (hl) hl.style.display = "none";
  }
  function showHl(rect) {
    var box = ensureHl();
    box.style.left = rect.x + "px";
    box.style.top = rect.y + "px";
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
    box.style.display = "block";
  }

  function parseInspPath(raw) {
    if (!raw || typeof raw !== "string") return null;
    var parts = raw.split(":");
    if (parts.length < 3) return { raw: raw, file: raw, line: 0, col: 0, inspTag: "", src: raw };
    var last = parts[parts.length - 1];
    var inspTag = "";
    if (!/^\d+$/.test(last)) inspTag = parts.pop();
    var col = Number(parts.pop()) || 0;
    var line = Number(parts.pop()) || 0;
    var file = parts.join(":");
    var src = line > 0 ? (col > 0 ? file + ":" + line + ":" + col : file + ":" + line) : file;
    return { raw: raw, file: file, line: line, col: col, inspTag: inspTag, src: src };
  }

  function shortSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + el.id;
    var parts = [];
    var cur = el;
    for (var i = 0; i < 4 && cur && cur.nodeType === 1 && cur !== document.body; i++) {
      var seg = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift("#" + cur.id);
        break;
      }
      var cls = typeof cur.className === "string" ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
      if (cls.length) seg += "." + cls.join(".");
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function inspectAt(x, y) {
    hideHl();
    var el = document.elementFromPoint(x, y);
    if (!el || el === hl) return null;
    var r = el.getBoundingClientRect();
    var host = el.closest ? el.closest("[data-insp-path]") : null;
    var parsed = host ? parseInspPath(host.getAttribute("data-insp-path")) : null;
    var tag = el.tagName.toLowerCase();
    var shared = !!(
      parsed &&
      parsed.inspTag &&
      (/^[A-Z]/.test(parsed.inspTag) || (host === el && parsed.inspTag.toLowerCase() !== tag))
    );
    var txt = (
      el.innerText ||
      el.textContent ||
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("alt") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    return {
      url: location.href,
      title: document.title || "",
      tag: tag,
      text: txt,
      selector: shortSelector(el),
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      src: parsed ? parsed.src : "",
      file: parsed ? parsed.file : "",
      line: parsed ? parsed.line : 0,
      col: parsed ? parsed.col : 0,
      inspTag: parsed ? parsed.inspTag : "",
      shared: shared,
    };
  }

  // ---- 仅响应来自可信 C2 父窗口（tauri://localhost）且口令匹配的消息 ----
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent || e.origin !== TRUSTED_PARENT) return;
    var m = e.data;
    if (!m || typeof m !== "object") return;

    // 1. 认证握手：只有来自 tauri://localhost 的 hello 才能激活桥接并换取缓冲日志
    if (m.c2pv === "hello") {
      if (typeof m.nonce !== "string" || m.nonce.length < 16 || m.nonce.length > 128) return;
      parentOrigin = e.origin;
      sessionNonce = m.nonce;
      hookInfoWatchers();
      post({
        c2pv: "ready",
        url: location.href,
        title: document.title || "",
        hasInspector: !!document.querySelector("[data-insp-path]"),
      });
      if (earlyConsole.length) {
        var queued = earlyConsole.splice(0, earlyConsole.length);
        for (var q = 0; q < queued.length; q++) post({ c2pv: "console", entry: queued[q] });
      }
      return;
    }

    // 2. 其余所有请求必须已经握手且携带一致 nonce
    if (!parentOrigin || !sessionNonce || m.nonce !== sessionNonce) return;

    if (m.c2pv === "ping") {
      reportInfo(true);
      post({
        c2pv: "pong",
        reqId: m.reqId,
        url: location.href,
        title: document.title || "",
        hasInspector: !!document.querySelector("[data-insp-path]"),
      });
      return;
    }
    if (m.c2pv === "pick-hover") {
      var info = inspectAt(Number(m.x) || 0, Number(m.y) || 0);
      if (info && info.rect.width > 0 && info.rect.height > 0) showHl(info.rect);
      post({ c2pv: "pick-hover-res", info: info });
      return;
    }
    if (m.c2pv === "pick-clear") {
      hideHl();
      return;
    }
    if (m.c2pv === "pick-at") {
      var picked = inspectAt(Number(m.x) || 0, Number(m.y) || 0);
      hideHl();
      requestAnimationFrame(function () {
        post({ c2pv: "pick-res", reqId: m.reqId, info: picked });
      });
      return;
    }
    if (m.c2pv === "query-text") {
      var maxChars = Math.min(Math.max(Number(m.maxChars) || 12000, 500), 60000);
      var headings = [];
      try {
        var hs = document.querySelectorAll("h1,h2,h3,h4,h5,h6");
        for (var i = 0; i < hs.length && headings.length < 80; i++) {
          var h = hs[i];
          var ht = (h.innerText || h.textContent || "").replace(/\s+/g, " ").trim();
          if (ht) headings.push({ level: Number(h.tagName.slice(1)), text: ht.slice(0, 200) });
        }
      } catch (_) {}
      var bodyText = "";
      try {
        bodyText = (document.body ? document.body.innerText : "") || "";
      } catch (_) {}
      bodyText = bodyText.replace(/\n{3,}/g, "\n\n").trim();
      var truncated = bodyText.length > maxChars;
      if (truncated) bodyText = bodyText.slice(0, maxChars);
      post({
        c2pv: "query-text-res",
        reqId: m.reqId,
        url: location.href,
        title: document.title || "",
        headings: headings,
        text: bodyText,
        truncated: truncated,
      });
      return;
    }
    if (m.c2pv === "query-rect") {
      var sel = String(m.selector || "");
      var target = null;
      try {
        if (sel) target = document.querySelector(sel);
      } catch (_) {}
      if (!target) {
        post({ c2pv: "query-rect-res", reqId: m.reqId, found: false, rect: null });
        return;
      }
      var scrolled = m.scroll ? scrollIntoViewIfNeeded(target) : false;
      // 滚动后等两帧再量，布局才稳定
      afterFrames(scrolled ? 2 : 0, function () {
        post({ c2pv: "query-rect-res", reqId: m.reqId, found: true, scrolled: scrolled, rect: rectOf(target) });
      });
      return;
    }
    if (m.c2pv === "act-click") {
      var ce = findEl(m.selector);
      if (!ce.el) {
        post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: ce.error });
        return;
      }
      scrollIntoViewIfNeeded(ce.el);
      afterFrames(1, function () {
        try {
          var r = ce.el.getBoundingClientRect();
          var cx = r.left + r.width / 2,
            cy = r.top + r.height / 2;
          var o = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: cx,
            clientY: cy,
            button: 0,
          };
          if (typeof PointerEvent === "function") {
            ce.el.dispatchEvent(
              new PointerEvent(
                "pointerdown",
                Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 1 }, o),
              ),
            );
          }
          ce.el.dispatchEvent(new MouseEvent("mousedown", Object.assign({ buttons: 1 }, o)));
          if (typeof ce.el.focus === "function") ce.el.focus({ preventScroll: true });
          if (typeof PointerEvent === "function") {
            ce.el.dispatchEvent(
              new PointerEvent("pointerup", Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true }, o)),
            );
          }
          ce.el.dispatchEvent(new MouseEvent("mouseup", o));
          ce.el.click();
          post({ c2pv: "act-res", reqId: m.reqId, ok: true, el: describe(ce.el), url: location.href });
        } catch (err) {
          post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: safeStr(err, 0).slice(0, 2000) });
        }
      });
      return;
    }
    if (m.c2pv === "act-fill") {
      var fe = findEl(m.selector);
      if (!fe.el) {
        post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: fe.error });
        return;
      }
      try {
        scrollIntoViewIfNeeded(fe.el);
        var res = fillEl(fe.el, m.value, !!m.submit);
        if (res) {
          post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: res });
          return;
        }
        post({ c2pv: "act-res", reqId: m.reqId, ok: true, el: describe(fe.el), value: valueOf(fe.el) });
      } catch (err) {
        post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: safeStr(err, 0).slice(0, 2000) });
      }
      return;
    }
    if (m.c2pv === "act-eval") {
      var code = String(m.code || "");
      var fn = null;
      // 先当表达式（可以直接写 document.title），语法不对再当函数体（要用 return 返回值）；两种都能 await
      try {
        fn = new Function("return (async () => (" + code + "\n))()");
      } catch (_) {
        try {
          fn = new Function("return (async () => {" + code + "\n})()");
        } catch (err) {
          post({ c2pv: "act-res", reqId: m.reqId, ok: false, error: safeStr(err, 0).slice(0, 2000) });
          return;
        }
      }
      var t0 = Date.now();
      Promise.resolve()
        .then(function () {
          return fn();
        })
        .then(
          function (v) {
            var out;
            try {
              out =
                v === undefined
                  ? "undefined"
                  : typeof v === "string"
                    ? v
                    : v instanceof Node
                      ? describe(v)
                      : JSON.stringify(v, null, 2);
            } catch (_) {
              out = safeStr(v, 0);
            }
            if (typeof out !== "string") out = safeStr(out, 0);
            var cap = Math.min(Math.max(Number(m.maxChars) || 20000, 200), 100000);
            post({
              c2pv: "act-res",
              reqId: m.reqId,
              ok: true,
              type: v === null ? "null" : typeof v,
              result: out.slice(0, cap),
              truncated: out.length > cap,
              ms: Date.now() - t0,
              url: location.href,
            });
          },
          function (err) {
            post({
              c2pv: "act-res",
              reqId: m.reqId,
              ok: false,
              error: safeStr(err, 0).slice(0, 4000),
              ms: Date.now() - t0,
            });
          },
        );
      return;
    }
  });

  // ---- 动作用到的小工具 ----
  function rectOf(el) {
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  }
  function afterFrames(n, cb) {
    if (n <= 0) return cb();
    requestAnimationFrame(function () {
      afterFrames(n - 1, cb);
    });
  }
  function scrollIntoViewIfNeeded(el) {
    var r = el.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw) return false;
    try {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    } catch (_) {
      el.scrollIntoView();
    }
    return true;
  }
  function findEl(selector) {
    var sel = String(selector || "");
    if (!sel) return { error: "缺少 selector" };
    var el = null;
    try {
      el = document.querySelector(sel);
    } catch (err) {
      return { error: "选择器不合法：" + sel };
    }
    return el ? { el: el } : { error: "页面里找不到：" + sel };
  }
  function describe(el) {
    if (!el || el.nodeType !== 1) return String(el);
    var t = (el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    return "<" + el.tagName.toLowerCase() + "> " + shortSelector(el) + (t ? " “" + t + "”" : "");
  }
  function valueOf(el) {
    if (el.isContentEditable) return (el.innerText || "").slice(0, 500);
    if (el.type === "checkbox" || el.type === "radio") return !!el.checked;
    return typeof el.value === "string" ? el.value.slice(0, 500) : null;
  }
  // 用原型上的 value setter 写值，再发 input / change，React / Vue 的受控组件才认
  function fillEl(el, value, submit) {
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
    var tag = el.tagName.toLowerCase();
    if (el.isContentEditable) {
      el.textContent = String(value == null ? "" : value);
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: String(value) }),
      );
    } else if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
      var want = value === true || value === "true" || value === "on" || value === 1 || value === "1";
      if (el.checked !== want) el.click();
    } else if (tag === "input" || tag === "textarea" || tag === "select") {
      var proto =
        tag === "input"
          ? HTMLInputElement.prototype
          : tag === "textarea"
            ? HTMLTextAreaElement.prototype
            : HTMLSelectElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      var v = String(value == null ? "" : value);
      if (tag === "select") {
        // 允许按显示文字选
        var opts = el.options,
          hit = null;
        for (var i = 0; i < opts.length; i++)
          if (opts[i].value === v) {
            hit = opts[i].value;
            break;
          }
        if (hit === null)
          for (var j = 0; j < opts.length; j++)
            if ((opts[j].text || "").trim() === v.trim()) {
              hit = opts[j].value;
              break;
            }
        if (hit === null) return "下拉框里没有这个选项：" + v;
        v = hit;
      }
      if (desc && desc.set) desc.set.call(el, v);
      else el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      return "不是输入框：<" + tag + ">（要写 input / textarea / select / contenteditable）";
    }
    if (submit) {
      var form = el.form || (el.closest ? el.closest("form") : null);
      if (form && typeof form.requestSubmit === "function") form.requestSubmit();
      else {
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
        );
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
      }
    }
    return null;
  }
})();
