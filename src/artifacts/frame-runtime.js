// 成品页面里的运行时（以文本内联进页面，不经 C2 界面的打包）。给成品用：
//   c2.storage.get(key) / c2.storage.set(key, value)   存进这个成品的 data.json，切版本不丢
//   c2.download(name, data, mime?)                     弹系统「存储」框，data 可以是文字、Blob、ArrayBuffer、TypedArray
// 在 C2 里经 postMessage 交给宿主，另单向报告运行错误；单独在浏览器打开时退回 localStorage 和浏览器下载；
// 装成 App 时（cfg.app）交给 App 自己的 WKWebView 外壳（webkit.messageHandlers.c2app，收发都是 JSON 文字）。
// 另外：页面出错时在底部显示一条；点外部链接不跳转，提示一句。
(function () {
  "use strict";
  var cfg = window.__C2ART__ || {};
  try {
    delete window.__C2ART__;
  } catch (e) {
    window.__C2ART__ = undefined;
  }
  var token = String(cfg.token || "");
  var mh = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.c2app;
  var app = !!cfg.app && !!mh;
  var standalone = !app && (!!cfg.standalone || window.parent === window);
  var seq = 0;
  var wait = {};

  function toast(text, bad) {
    var show = function () {
      var el = document.createElement("div");
      el.setAttribute("data-c2-toast", "");
      el.textContent = text;
      el.style.cssText =
        "position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;padding:7px 10px;border-radius:7px;" +
        "font:12px/1.5 -apple-system,system-ui,sans-serif;white-space:pre-wrap;word-break:break-word;box-shadow:0 2px 10px rgba(0,0,0,.18);" +
        (bad ? "background:#fdecec;color:#a11;border:1px solid #f3b9b9" : "background:#222;color:#fff");
      document.body.appendChild(el);
      setTimeout(
        function () {
          el.remove();
        },
        bad ? 12000 : 3000,
      );
    };
    if (document.body) show();
    else document.addEventListener("DOMContentLoaded", show);
  }
  var embedded = !standalone && !app && !!token;
  var reported = new Set();
  function errorMessage(error) {
    try {
      if (error && error.message) return (error.name ? error.name + ": " : "") + error.message;
      return String(error) || "未知错误";
    } catch (_) {
      return "未知错误";
    }
  }
  function report(message, error, line, col, componentStack) {
    if (embedded) {
      message = message.slice(0, 2000);
      if (reported.size >= 10 || reported.has(message)) return;
      reported.add(message);
      var stack = "";
      try {
        if (error && typeof error.stack === "string") stack = error.stack;
      } catch (_) {}
      if (typeof componentStack === "string" && componentStack) stack += "\n" + componentStack;
      stack = stack.slice(0, 4000);
      window.parent.postMessage(
        { c2art: token, id: 0, type: "error", message: message, stack: stack, line: line, col: col },
        "*",
      );
    }
    toast("成品出错：" + message, true);
  }
  window.addEventListener("error", function (e) {
    report(e.message || errorMessage(e.error ?? ""), e.error, e.lineno, e.colno, e.componentStack);
  });
  window.addEventListener("unhandledrejection", function (e) {
    report(errorMessage(e.reason), e.reason);
  });

  // WebKit 会抹掉沙箱里未捕获异常的细节，在回调边界先派发完整事件。
  var dispatching = false;
  function dispatchError(error, info) {
    if (dispatching) return;
    dispatching = true;
    try {
      var init = { message: errorMessage(error), error: error };
      if (error) {
        try {
          var file = error.sourceURL || error.fileName;
          var line = error.line || error.lineNumber;
          var col = error.column || error.columnNumber;
          if (typeof file === "string") init.filename = file;
          if (Number.isInteger(line) && line > 0) init.lineno = line;
          if (Number.isInteger(col) && col > 0) init.colno = col;
        } catch (_) {}
      }
      var event = new ErrorEvent("error", init);
      if (info) event.componentStack = info.componentStack;
      window.dispatchEvent(event);
    } finally {
      dispatching = false;
    }
  }
  if (cfg.react) window.__C2ReactError = dispatchError;
  if (embedded) {
    var wrappers = new WeakMap();
    function wrap(listener) {
      var fn = typeof listener === "function";
      if (!fn && (!listener || typeof listener !== "object")) return listener;
      var wrapped = wrappers.get(listener);
      if (!wrapped) {
        wrapped = function () {
          try {
            return fn ? Reflect.apply(listener, this, arguments) : listener.handleEvent(arguments[0]);
          } catch (error) {
            dispatchError(error);
          }
        };
        wrappers.set(listener, wrapped);
      }
      return wrapped;
    }
    var proto = EventTarget.prototype;
    var add = proto.addEventListener,
      remove = proto.removeEventListener;
    proto.addEventListener = function (type, listener) {
      if (arguments.length > 1) arguments[1] = wrap(listener);
      return add.apply(this, arguments);
    };
    proto.removeEventListener = function (type, listener) {
      if (arguments.length > 1) arguments[1] = wrappers.get(listener) || listener;
      return remove.apply(this, arguments);
    };
    ["setTimeout", "setInterval", "requestAnimationFrame"].forEach(function (name) {
      var schedule = window[name];
      window[name] = function (callback) {
        if (typeof callback === "function") arguments[0] = wrap(callback);
        return schedule.apply(this, arguments);
      };
    });
  }

  if (!standalone && !app) {
    document.addEventListener(
      "click",
      function (e) {
        var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
        if (!a) return;
        var href = a.getAttribute("href") || "";
        if (href.charAt(0) === "#") return;
        e.preventDefault();
        toast("成品里不能打开链接：" + href);
      },
      true,
    );
  }

  function ask(type, body) {
    if (app) {
      var m = { type: type };
      for (var k0 in body) m[k0] = body[k0];
      return Promise.resolve(mh.postMessage(JSON.stringify(m))).then(function (r) {
        var d = typeof r === "string" ? JSON.parse(r) : r || {};
        if (d.error) throw new Error(d.error);
        return d.value === undefined ? null : d.value;
      });
    }
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var timer = setTimeout(
        function () {
          if (!wait[id]) return;
          delete wait[id];
          reject(new Error("C2 没有回应"));
        },
        type === "download" ? 300000 : 20000,
      );
      wait[id] = { resolve: resolve, reject: reject, timer: timer };
      var msg = { c2art: token, id: id, type: type };
      for (var k in body) msg[k] = body[k];
      window.parent.postMessage(msg, "*");
    });
  }
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var d = e.data;
    if (!d || d.c2art !== token || typeof d.id !== "number" || !wait[d.id]) return;
    var w = wait[d.id];
    delete wait[d.id];
    clearTimeout(w.timer);
    if (d.error) w.reject(new Error(d.error));
    else w.resolve(d.value);
  });

  // ---- 单独打开时：localStorage（先用导出时的数据快照）----
  var lsKey = "c2-artifact:" + (cfg.id || "x");
  var mem = null;
  function localData() {
    if (mem) return mem;
    try {
      mem = JSON.parse(localStorage.getItem(lsKey) || "null");
    } catch (e) {
      mem = null;
    }
    if (!mem || typeof mem !== "object") mem = cfg.data && typeof cfg.data === "object" ? cfg.data : {};
    return mem;
  }
  function clone(v) {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  }

  function checkKey(key) {
    if (typeof key !== "string" || !key || key.length > 200) throw new Error("c2.storage 的 key 要是 1–200 字的字符串");
  }

  function toB64(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function bytesOf(data) {
    if (data instanceof Blob)
      return data.arrayBuffer().then(function (b) {
        return new Uint8Array(b);
      });
    if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data));
    if (ArrayBuffer.isView(data)) return Promise.resolve(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return Promise.reject(new Error("c2.download 的 data 要是文字、Blob、ArrayBuffer 或 TypedArray"));
  }

  var c2 = {
    standalone: standalone,
    app: app,
    storage: {
      get: function (key) {
        try {
          checkKey(key);
        } catch (e) {
          return Promise.reject(e);
        }
        if (standalone) return Promise.resolve(clone(localData()[key]));
        return ask("storage.get", { key: key });
      },
      set: function (key, value) {
        try {
          checkKey(key);
        } catch (e) {
          return Promise.reject(e);
        }
        var v;
        try {
          v = value === undefined ? null : JSON.parse(JSON.stringify(value));
        } catch (e) {
          return Promise.reject(new Error("c2.storage.set 只能存能转成 JSON 的值"));
        }
        if (standalone) {
          var d = localData();
          if (v === null) delete d[key];
          else d[key] = v;
          try {
            localStorage.setItem(lsKey, JSON.stringify(d));
          } catch (e) {
            return Promise.reject(e);
          }
          return Promise.resolve();
        }
        return ask("storage.set", { key: key, value: v }).then(function () {});
      },
    },
    download: function (name, data, mime) {
      name =
        String(name || "download")
          .split(/[\\/]/)
          .pop()
          .slice(0, 120) || "download";
      if (standalone) {
        var blob = data instanceof Blob ? data : new Blob([data], { type: mime || "application/octet-stream" });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          URL.revokeObjectURL(a.href);
          a.remove();
        }, 1000);
        return Promise.resolve({ path: null });
      }
      if (typeof data === "string") return ask("download", { name: name, text: data });
      return bytesOf(data).then(function (b) {
        return ask("download", { name: name, b64: toB64(b) });
      });
    },
  };
  Object.freeze(c2.storage);
  Object.defineProperty(window, "c2", { value: Object.freeze(c2), enumerable: true });
})();
