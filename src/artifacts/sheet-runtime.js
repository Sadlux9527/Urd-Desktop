// 表格成品的页面（以文本内联进成品页面，不经 C2 界面的打包）。跑在成品 iframe、浏览器单文件页、安装成的 App 里，
// 都靠 frame-runtime.js 给的 window.c2。
//   源码（每一版）：CSV / TSV 文字，第一行是列名
//   编辑：存在 c2.storage 的 "sheet" 键（data.json，不跟版本走）：{ v:1, base:版本号, cols:[列名], rows:[[文字]], at }
//   编辑是在别的版本上做的：先显示这一版原样，提示可以改用那份编辑；在这版上一改，旧编辑挪到 "sheet.prev"
// 功能：改单元格（双击 / 回车 / 直接打字）、方向键和 Tab 移动、粘贴一块（从 Excel、Numbers 复制来的也行）、
// 加行加列、删行删列、改列名、按列排序、每列筛选和全表搜索、数字列合计、撤销重做、导入导出 CSV。
(function () {
  "use strict";
  var cfg = window.__C2SHEET__ || {};
  try {
    delete window.__C2SHEET__;
  } catch (e) {
    window.__C2SHEET__ = undefined;
  }
  var c2 = window.c2;
  var N = cfg.version || 1;
  var MAX_SHOW = 3000;
  var KEY = "sheet";
  var MAC = /^(Mac|iP)/.test(navigator.platform);
  var UNDO = MAC ? "⌘Z" : "Ctrl+Z";

  // ---------- CSV ----------
  function guessDelim(text) {
    var line = text.split(/\r\n|\r|\n/, 1)[0] || "";
    var n = function (ch) {
      return line.split(ch).length - 1;
    };
    var t = n("\t"),
      c = n(","),
      s = n(";");
    if (t > 0 && t >= c) return "\t";
    if (s > c) return ";";
    return ",";
  }
  function parseCsv(text, delim) {
    text = String(text || "");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    delim = delim || guessDelim(text);
    var rows = [],
      row = [],
      f = "",
      q = false,
      i = 0,
      L = text.length,
      ch;
    while (i < L) {
      ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            f += '"';
            i += 2;
            continue;
          }
          q = false;
          i++;
          continue;
        }
        f += ch;
        i++;
        continue;
      }
      if (ch === '"' && f === "") {
        q = true;
        i++;
        continue;
      }
      if (ch === delim) {
        row.push(f);
        f = "";
        i++;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(f);
        rows.push(row);
        row = [];
        f = "";
        i++;
        continue;
      }
      f += ch;
      i++;
    }
    if (f !== "" || row.length) {
      row.push(f);
      rows.push(row);
    }
    while (
      rows.length &&
      rows[rows.length - 1].every(function (x) {
        return x === "";
      })
    )
      rows.pop();
    return rows;
  }
  function csvField(s) {
    s = s == null ? "" : String(s);
    return /[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(m) {
    var out = [m.cols.map(csvField).join(",")];
    for (var r = 0; r < m.rows.length; r++) out.push(m.rows[r].map(csvField).join(","));
    return out.join("\r\n") + "\r\n";
  }
  function fromRows(rows) {
    if (!rows.length)
      return {
        cols: ["A", "B", "C"],
        rows: [
          ["", "", ""],
          ["", "", ""],
          ["", "", ""],
        ],
      };
    var w = 0;
    rows.forEach(function (r) {
      if (r.length > w) w = r.length;
    });
    var cols = rows[0].slice();
    for (var c = 0; c < w; c++) if (cols[c] == null || cols[c] === "") cols[c] = "列 " + (c + 1);
    var body = rows.slice(1).map(function (r) {
      var x = r.slice();
      while (x.length < w) x.push("");
      return x;
    });
    return { cols: cols, rows: body };
  }
  function fromSource() {
    var m = fromRows(parseCsv(cfg.source || "", cfg.delim));
    return { v: 1, base: N, cols: m.cols, rows: m.rows, at: 0 };
  }
  function valid(m) {
    return (
      m &&
      typeof m === "object" &&
      Array.isArray(m.cols) &&
      Array.isArray(m.rows) &&
      m.rows.every(function (r) {
        return Array.isArray(r);
      })
    );
  }
  function normalize(m) {
    var w = m.cols.length;
    m.cols = m.cols.map(function (x) {
      return String(x == null ? "" : x);
    });
    m.rows = m.rows.map(function (r) {
      var x = r.slice(0, Math.max(w, r.length)).map(function (v) {
        return v == null ? "" : String(v);
      });
      while (x.length < w) x.push("");
      return x.slice(0, w);
    });
    return m;
  }
  function copy(m) {
    return {
      v: 1,
      base: m.base,
      cols: m.cols.slice(),
      rows: m.rows.map(function (r) {
        return r.slice();
      }),
      at: m.at,
    };
  }

  // ---------- 数字 ----------
  function num(s) {
    if (s == null) return NaN;
    var t = String(s)
      .trim()
      .replace(/[,\s¥$€£￥]/g, "")
      .replace(/%$/, "");
    if (!t || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return NaN;
    return Number(t);
  }
  function colIsNumber(c) {
    var seen = 0;
    for (var r = 0; r < model.rows.length; r++) {
      var v = model.rows[r][c];
      if (v === "") continue;
      if (isNaN(num(v))) return false;
      seen++;
    }
    return seen > 0;
  }
  function fmt(n) {
    if (!isFinite(n)) return "";
    var r = Math.round(n * 1e6) / 1e6;
    return r.toLocaleString(undefined, { maximumFractionDigits: 6 });
  }

  // ---------- 状态 ----------
  var model = fromSource();
  var stored = null; // 磁盘上的 "sheet"（载入时）
  var dirty = false; // 和这一版原样不同
  var foreign = null; // 别的版本上做的编辑（还没改用）
  var undo = [],
    redo = [];
  var sort = null; // { c, dir: 1|-1 }
  var filters = {}; // 列号 → 文字
  var query = "";
  var view = []; // 显示的行（model.rows 的下标）
  var act = { r: 0, c: 0 }; // 当前单元格（view 下标、列号）
  var editing = null; // { td, input, r, c, old }
  var saveTimer = 0,
    saving = false,
    pending = false;

  // ---------- 页面 ----------
  var css = [
    ":root{color-scheme:light dark;--bg:Canvas;--fg:CanvasText;--line:color-mix(in srgb,CanvasText 16%,transparent);--soft:color-mix(in srgb,CanvasText 5%,transparent);",
    "--head:color-mix(in srgb,CanvasText 7%,Canvas);--acc:var(--c2-accent,var(--accent,#2f6fdf));--mut:color-mix(in srgb,CanvasText 55%,transparent)}",
    "html,body{margin:0;height:100%}body{font:13px/1.45 -apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;background:var(--bg);color:var(--fg);display:flex;flex-direction:column}",
    ".bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 10px;border-bottom:1px solid var(--line)}",
    ".bar input[type=search]{flex:1 1 140px;min-width:100px;font:inherit;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit}",
    "button,.btn{font:inherit;padding:3px 9px;min-height:26px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:4px}",
    "button:hover,.btn:hover{background:var(--soft)}button:disabled{opacity:.45;cursor:default}button:focus-visible,.btn:focus-within,input:focus-visible{outline:2px solid var(--acc);outline-offset:1px}",
    ".btn input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}",
    ".info{color:var(--mut);font-size:12px;white-space:nowrap}.save{margin-left:auto}",
    ".note{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:7px 10px;border-bottom:1px solid var(--line);background:color-mix(in srgb,#e0a100 14%,var(--bg));font-size:12px}",
    ".note[hidden]{display:none}",
    ".wrap{flex:1;overflow:auto;position:relative}.wrap:focus-visible{outline:none}",
    "table{border-collapse:separate;border-spacing:0;min-inline-size:100%}",
    "th,td{border-right:1px solid var(--line);border-bottom:1px solid var(--line);padding:0;text-align:left;vertical-align:top}",
    "thead th,thead td{position:sticky;background:var(--head);z-index:2}thead tr:first-child th{top:0}thead tr.filters td{top:var(--h1,31px)}",
    "tfoot td,tfoot th{position:sticky;bottom:0;background:var(--head);z-index:2;color:var(--mut);font-size:12px;padding:4px 8px;text-align:right}",
    ".rn{position:sticky;left:0;z-index:1;background:var(--head);color:var(--mut);font-size:11px;text-align:right;min-width:42px;padding:0 4px;white-space:nowrap}",
    "thead .rn,tfoot .rn{z-index:3}",
    ".h{display:flex;align-items:stretch}.h .sort{flex:1;border:0;border-radius:0;justify-content:space-between;font-weight:600;min-height:30px;padding:4px 8px;white-space:nowrap;text-align:left}",
    ".h .x,.rn .x{border:0;border-radius:4px;padding:0 6px;min-height:22px;color:var(--mut);opacity:0}th:hover .x,th:focus-within .x,tr:hover .rn .x,.rn .x:focus-visible{opacity:1}",
    ".ic{width:10px;height:10px;opacity:.25}th[aria-sort] .ic{opacity:.9}th[aria-sort=descending] .ic{transform:rotate(180deg)}",
    ".h input{flex:1;font:inherit;font-weight:600;padding:4px 8px;border:0;background:var(--bg);color:inherit;min-width:60px}",
    "tr.filters input{width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:3px 8px;border:0;background:transparent;color:inherit;min-width:60px}",
    "tbody td{padding:4px 8px;min-width:70px;max-width:360px;white-space:pre-wrap;word-break:break-word;cursor:cell}",
    "tbody td.n{text-align:right;font-variant-numeric:tabular-nums}",
    "tbody td:focus{outline:2px solid var(--acc);outline-offset:-2px}",
    "tbody td.ed{padding:0}tbody td.ed input{width:100%;box-sizing:border-box;font:inherit;padding:4px 8px;border:0;outline:2px solid var(--acc);outline-offset:-2px;background:var(--bg);color:inherit}",
    "tbody tr:nth-child(even) td{background:var(--soft)}",
    ".more{padding:8px 12px;color:var(--mut);font-size:12px}",
    ".vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
  ].join("\n");
  var ICON = '<svg class="ic" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 2 9 8H1z" fill="currentColor"/></svg>';

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs)
      for (var k in attrs) {
        if (k === "text") e.textContent = attrs[k];
        else if (k === "html") e.innerHTML = attrs[k];
        else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
      }
    (kids || []).forEach(function (x) {
      if (x) e.appendChild(x);
    });
    return e;
  }

  var style = el("style", { text: css });
  document.head.appendChild(style);
  var q = el("input", { type: "search", placeholder: "搜索所有列", "aria-label": "搜索所有列" });
  var count = el("span", { class: "info", "aria-live": "off" });
  var bAddRow = el("button", { type: "button", text: "+ 行", title: "在末尾加一行" });
  var bAddCol = el("button", { type: "button", text: "+ 列", title: "在最右边加一列" });
  var bUndo = el("button", { type: "button", text: "撤销", title: "撤销（" + UNDO + "）" });
  var bRedo = el("button", { type: "button", text: "重做", title: "重做（" + (MAC ? "⇧⌘Z" : "Ctrl+Y") + "）" });
  var fileIn = el("input", {
    type: "file",
    accept: ".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain",
    tabindex: "-1",
  });
  var bImport = el("label", { class: "btn", tabindex: "0", title: "用一份 CSV 换掉整张表（可以撤销）" }, [
    document.createTextNode("导入 CSV"),
    fileIn,
  ]);
  var bExport = el("button", { type: "button", text: "导出 CSV" });
  var bReset = el("button", { type: "button", text: "还原成 v" + N, title: "丢掉在这版上的编辑（可以撤销）" });
  var saveEl = el("span", { class: "info save" });
  var bar = el("div", { class: "bar" }, [q, count, bAddRow, bAddCol, bUndo, bRedo, bImport, bExport, bReset, saveEl]);
  var note = el("div", { class: "note", hidden: true });
  var table = el("table", { role: "grid", "aria-labelledby": "c2s-cap" });
  var cap = el("caption", { id: "c2s-cap", class: "vh", text: cfg.title || "表格" });
  var thead = el("thead"),
    tbody = el("tbody"),
    tfoot = el("tfoot");
  table.appendChild(cap);
  table.appendChild(thead);
  table.appendChild(tbody);
  table.appendChild(tfoot);
  var more = el("div", { class: "more", hidden: true });
  var wrap = el("div", { class: "wrap", role: "region", "aria-labelledby": "c2s-cap", tabindex: "-1" }, [table, more]);
  var live = el("div", { class: "vh", role: "status" });

  function mount() {
    document.body.appendChild(bar);
    document.body.appendChild(note);
    document.body.appendChild(wrap);
    document.body.appendChild(live);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);

  // ---------- 显示 ----------
  var collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  var numCols = [];

  function matchFilter(v, f, isNum) {
    f = f.trim();
    if (!f) return true;
    var m = /^(>=|<=|!=|>|<|=)\s*(.+)$/.exec(f);
    if (m && isNum) {
      var a = num(v),
        b = num(m[2]);
      if (isNaN(b)) return false;
      switch (m[1]) {
        case ">":
          return a > b;
        case "<":
          return a < b;
        case ">=":
          return a >= b;
        case "<=":
          return a <= b;
        case "=":
          return a === b;
        case "!=":
          return a !== b;
      }
    }
    if (m && m[1] === "=") return String(v).toLowerCase() === m[2].toLowerCase();
    if (m && m[1] === "!=") return String(v).toLowerCase() !== m[2].toLowerCase();
    return String(v).toLowerCase().indexOf(f.toLowerCase()) >= 0;
  }

  function computeView() {
    numCols = model.cols.map(function (_, c) {
      return colIsNumber(c);
    });
    var qq = query.trim().toLowerCase();
    var out = [];
    for (var r = 0; r < model.rows.length; r++) {
      var row = model.rows[r],
        ok = true;
      for (var c in filters) {
        if (!matchFilter(row[c] == null ? "" : row[c], filters[c], numCols[c])) {
          ok = false;
          break;
        }
      }
      if (ok && qq)
        ok = row.some(function (v) {
          return String(v).toLowerCase().indexOf(qq) >= 0;
        });
      if (ok) out.push(r);
    }
    if (sort && sort.c < model.cols.length) {
      var c0 = sort.c,
        d = sort.dir,
        isN = numCols[c0];
      out.sort(function (a, b) {
        var x = model.rows[a][c0],
          y = model.rows[b][c0];
        if (x === "" && y !== "") return 1; // 空的总在最后
        if (y === "" && x !== "") return -1;
        return d * (isN ? num(x) - num(y) : collator.compare(x, y));
      });
    }
    view = out;
  }

  function renderHead() {
    thead.textContent = "";
    var tr = el("tr");
    tr.appendChild(el("th", { class: "rn", scope: "col", text: "#" }));
    model.cols.forEach(function (name, c) {
      var th = el("th", { scope: "col", "data-c": c });
      if (sort && sort.c === c) th.setAttribute("aria-sort", sort.dir > 0 ? "ascending" : "descending");
      var b = el("button", { type: "button", class: "sort", "data-c": c, title: "按这一列排序；双击改列名" });
      b.appendChild(document.createTextNode(name));
      b.insertAdjacentHTML("beforeend", ICON);
      th.appendChild(
        el("div", { class: "h" }, [
          b,
          el("button", {
            type: "button",
            class: "x",
            "data-delcol": c,
            "aria-label": "删除「" + name + "」这一列",
            title: "删除这一列",
            text: "×",
          }),
        ]),
      );
      tr.appendChild(th);
    });
    thead.appendChild(tr);
    var fr = el("tr", { class: "filters" });
    fr.appendChild(el("td", { class: "rn" }));
    model.cols.forEach(function (name, c) {
      var inp = el("input", {
        type: "search",
        "data-f": c,
        placeholder: numCols[c] ? "筛选，如 >100" : "筛选",
        "aria-label": "筛选「" + name + "」",
      });
      inp.value = filters[c] || "";
      fr.appendChild(el("td", {}, [inp]));
    });
    thead.appendChild(fr);
    requestAnimationFrame(function () {
      var h = tr.getBoundingClientRect().height;
      if (h) table.style.setProperty("--h1", h + "px");
    });
  }

  function cellTd(r, c) {
    var v = model.rows[r][c];
    var td = el("td", { tabindex: "-1", "data-r": r, "data-c": c, class: numCols[c] ? "n" : null });
    td.textContent = v;
    return td;
  }

  function renderBody() {
    tbody.textContent = "";
    var n = Math.min(view.length, MAX_SHOW);
    var frag = document.createDocumentFragment();
    for (var i = 0; i < n; i++) {
      var r = view[i];
      var tr = el("tr", { "data-r": r });
      var rn = el("th", { class: "rn", scope: "row" });
      rn.appendChild(document.createTextNode(String(r + 1)));
      rn.appendChild(
        el("button", {
          type: "button",
          class: "x",
          "data-delrow": r,
          "aria-label": "删除第 " + (r + 1) + " 行",
          title: "删除这一行",
          text: "×",
        }),
      );
      tr.appendChild(rn);
      for (var c = 0; c < model.cols.length; c++) tr.appendChild(cellTd(r, c));
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    more.hidden = view.length <= MAX_SHOW;
    more.textContent =
      view.length > MAX_SHOW ? "只显示了前 " + MAX_SHOW + " 行（共 " + view.length + " 行符合），用筛选缩小范围。" : "";
  }

  function renderFoot() {
    tfoot.textContent = "";
    if (!numCols.some(Boolean)) return;
    var tr = el("tr");
    tr.appendChild(el("th", { class: "rn", scope: "row", text: "合计" }));
    model.cols.forEach(function (_, c) {
      var td = el("td");
      if (numCols[c]) {
        var s = 0,
          k = 0;
        view.forEach(function (r) {
          var x = num(model.rows[r][c]);
          if (!isNaN(x)) {
            s += x;
            k++;
          }
        });
        td.textContent = k ? fmt(s) : "";
        td.title = k ? "合计 " + fmt(s) + "，平均 " + fmt(s / k) + "，" + k + " 个数" : "";
      }
      tr.appendChild(td);
    });
    tfoot.appendChild(tr);
  }

  function renderInfo() {
    var total = model.rows.length;
    count.textContent =
      (view.length === total ? total + " 行" : view.length + " / " + total + " 行") + " · " + model.cols.length + " 列";
    bUndo.disabled = !undo.length;
    bRedo.disabled = !redo.length;
    bReset.hidden = !dirty;
  }

  function render(keepFocus) {
    computeView();
    renderHead();
    renderBody();
    renderFoot();
    renderInfo();
    if (keepFocus) focusCell(act.r, act.c);
  }

  function tdAt(vr, c) {
    var r = view[vr];
    if (r == null) return null;
    return tbody.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
  }
  function focusCell(vr, c) {
    if (!view.length || !model.cols.length) return;
    vr = Math.max(0, Math.min(vr, Math.min(view.length, MAX_SHOW) - 1));
    c = Math.max(0, Math.min(c, model.cols.length - 1));
    act = { r: vr, c: c };
    var td = tdAt(vr, c);
    if (td) {
      td.focus({ preventScroll: false });
    }
  }

  // ---------- 保存 ----------
  function setSave(t) {
    saveEl.textContent = t;
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    setSave("未保存…");
    saveTimer = setTimeout(flush, 400);
  }
  var onSaved = [];
  var saveErr = ""; // 最近一次没存上的原因，存上了就清
  /** 手上的改动马上存，存完（或没什么要存）叫 done(没存上的原因，存上了是空的) */
  function saveNow(done) {
    if (editing) endEdit(true);
    if (saveTimer) flush();
    if (saving) onSaved.push(done);
    else done(saveErr);
  }
  // 点到成品外面去了：可能马上要换成品、换版本
  window.addEventListener("blur", function () {
    saveNow(function () {});
  });
  // 宿主要读存的编辑（「存成新版本」「附到输入框」），先等这边存完
  window.addEventListener("message", function (e) {
    if (e.source === window.parent && e.data && e.data.c2sheet === "save")
      saveNow(function (err) {
        window.parent.postMessage({ c2sheet: "saved", error: err || "" }, "*");
      });
  });
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (saving) {
      pending = true;
      return;
    }
    saving = true;
    var data = dirty ? copy(model) : null;
    if (data) {
      data.base = N;
      data.at = Date.now();
    }
    var pre = Promise.resolve();
    // 头一次在这版上改，而磁盘上是别的版本的编辑：先挪到 sheet.prev，留一份
    if (stored && stored.base !== N && !stored.__moved) {
      var old = stored;
      pre = c2.storage.set(KEY + ".prev", old).then(function () {
        old.__moved = true;
      });
    }
    pre
      .then(function () {
        return c2.storage.set(KEY, data);
      })
      .then(
        function () {
          stored = data;
          saveErr = "";
          if (foreign) {
            foreign = null;
            note.hidden = true;
          }
          setSave(dirty ? "已保存" : "和 v" + N + " 原样相同");
        },
        function (e) {
          saveErr = String(e && e.message ? e.message : e);
          setSave("没存上：" + saveErr);
        },
      )
      .then(function () {
        saving = false;
        if (pending) {
          pending = false;
          flush();
        } else
          onSaved.splice(0).forEach(function (f) {
            f(saveErr);
          });
      });
  }

  // ---------- 改动 ----------
  function push(op) {
    undo.push(op);
    if (undo.length > 200) undo.shift();
    redo = [];
  }
  function snapshotOp(label) {
    return { t: "snap", label: label, before: copy(model), dirty: dirty };
  }
  function commitSnap(op) {
    op.after = copy(model);
    push(op);
    dirty = true;
    scheduleSave();
  }
  function setCell(r, c, v, record) {
    var old = model.rows[r][c];
    if (old === v) return false;
    model.rows[r][c] = v;
    if (record) {
      push({ t: "cell", r: r, c: c, old: old, now: v, dirty: dirty });
      dirty = true;
      scheduleSave();
    }
    return true;
  }
  function applyOp(op, back) {
    if (op.t === "cell") {
      model.rows[op.r][op.c] = back ? op.old : op.now;
      dirty = back ? op.dirty : true;
    } else {
      model = copy(back ? op.before : op.after);
      dirty = back ? op.dirty : true;
    }
    scheduleSave();
    render(true);
    say((back ? "已撤销" : "已重做") + (op.label ? "：" + op.label : ""));
  }
  function doUndo() {
    var op = undo.pop();
    if (!op) return;
    redo.push(op);
    applyOp(op, true);
  }
  function doRedo() {
    var op = redo.pop();
    if (!op) return;
    undo.push(op);
    applyOp(op, false);
  }
  function say(t) {
    live.textContent = t;
  }

  // ---------- 编辑单元格 ----------
  function beginEdit(td, initial) {
    if (editing) endEdit(true);
    var r = +td.dataset.r,
      c = +td.dataset.c;
    var old = model.rows[r][c];
    var input = el("input", { type: "text", "aria-label": model.cols[c] + "，第 " + (r + 1) + " 行" });
    input.value = initial != null ? initial : old;
    td.textContent = "";
    td.classList.add("ed");
    td.appendChild(input);
    editing = { td: td, input: input, r: r, c: c, old: old };
    input.focus();
    var L = input.value.length;
    input.setSelectionRange(L, L);
  }
  function endEdit(save) {
    if (!editing) return;
    var e = editing;
    editing = null;
    var v = e.input.value;
    var changed = save && v !== e.old;
    if (changed) setCell(e.r, e.c, v, true);
    if (changed && (numCols[e.c] !== colIsNumber(e.c) || sort || Object.keys(filters).length || query)) {
      render(false); // 排序、筛选、列类型可能变了
    } else {
      e.td.classList.remove("ed");
      e.td.textContent = model.rows[e.r][e.c];
      if (changed) {
        renderFoot();
        renderInfo();
      }
    }
  }

  function move(dr, dc) {
    var vr = act.r + dr,
      c = act.c + dc;
    if (c >= model.cols.length) {
      c = 0;
      vr++;
    }
    if (c < 0) {
      c = model.cols.length - 1;
      vr--;
    }
    focusCell(vr, c);
  }

  // ---------- 结构 ----------
  function addRow(at) {
    var op = snapshotOp("加一行");
    var row = model.cols.map(function () {
      return "";
    });
    if (at == null || at >= model.rows.length) model.rows.push(row);
    else model.rows.splice(at, 0, row);
    commitSnap(op);
    render(false);
    var idx = view.indexOf(at == null ? model.rows.length - 1 : at);
    if (idx >= 0) focusCell(idx, 0);
    say("加了一行");
  }
  function addCol() {
    var op = snapshotOp("加一列");
    var name = "列 " + (model.cols.length + 1);
    model.cols.push(name);
    model.rows.forEach(function (r) {
      r.push("");
    });
    commitSnap(op);
    render(false);
    renameCol(model.cols.length - 1);
  }
  function delRow(r) {
    var op = snapshotOp("删掉第 " + (r + 1) + " 行");
    model.rows.splice(r, 1);
    commitSnap(op);
    render(false);
    focusCell(Math.min(act.r, view.length - 1), act.c);
    say("删掉了第 " + (r + 1) + " 行，" + UNDO + " 撤销");
  }
  function delCol(c) {
    if (model.cols.length <= 1) {
      say("至少留一列");
      return;
    }
    var op = snapshotOp("删掉「" + model.cols[c] + "」列");
    model.cols.splice(c, 1);
    model.rows.forEach(function (r) {
      r.splice(c, 1);
    });
    var nf = {};
    for (var k in filters) {
      var i = +k;
      if (i < c) nf[i] = filters[k];
      else if (i > c) nf[i - 1] = filters[k];
    }
    filters = nf;
    if (sort) {
      if (sort.c === c) sort = null;
      else if (sort.c > c) sort.c--;
    }
    commitSnap(op);
    render(false);
    say("删掉了一列，" + UNDO + " 撤销");
  }
  function renameCol(c) {
    var th = thead.querySelector('th[data-c="' + c + '"]');
    if (!th) return;
    var box = th.querySelector(".h");
    var inp = el("input", { type: "text", "aria-label": "列名" });
    inp.value = model.cols[c];
    box.textContent = "";
    box.appendChild(inp);
    inp.focus();
    inp.select();
    var done = false;
    var finish = function (save) {
      if (done) return;
      done = true;
      var v = inp.value.trim();
      if (save && v && v !== model.cols[c]) {
        var op = snapshotOp("改列名");
        model.cols[c] = v;
        commitSnap(op);
      }
      render(false);
    };
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    inp.addEventListener("blur", function () {
      finish(true);
    });
  }
  function replaceAll(m, label) {
    var op = snapshotOp(label);
    model = { v: 1, base: N, cols: m.cols, rows: m.rows, at: 0 };
    sort = null;
    filters = {};
    query = "";
    q.value = "";
    commitSnap(op);
    render(false);
    focusCell(0, 0);
  }

  // ---------- 粘贴一块 ----------
  function pasteBlock(text) {
    var rows = parseCsv(text, text.indexOf("\t") >= 0 ? "\t" : null);
    if (!rows.length) return;
    if (rows.length === 1 && rows[0].length === 1) {
      var r0 = view[act.r];
      if (r0 == null) return;
      setCell(r0, act.c, rows[0][0], true);
      render(true);
      return;
    }
    var op = snapshotOp("粘贴 " + rows.length + " 行");
    var startR = view[act.r] == null ? model.rows.length : view[act.r];
    var startC = act.c;
    var needCols =
      startC +
      Math.max.apply(
        null,
        rows.map(function (r) {
          return r.length;
        }),
      );
    while (model.cols.length < needCols) {
      model.cols.push("列 " + (model.cols.length + 1));
      model.rows.forEach(function (r) {
        r.push("");
      });
    }
    for (var i = 0; i < rows.length; i++) {
      var rr = startR + i;
      while (rr >= model.rows.length)
        model.rows.push(
          model.cols.map(function () {
            return "";
          }),
        );
      for (var j = 0; j < rows[i].length; j++) model.rows[rr][startC + j] = rows[i][j];
    }
    commitSnap(op);
    render(true);
    say("粘贴了 " + rows.length + " 行");
  }

  // ---------- 事件 ----------
  thead.addEventListener("click", function (e) {
    var t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.delcol != null) {
      delCol(+t.dataset.delcol);
      return;
    }
    if (t.classList.contains("sort")) {
      var c = +t.dataset.c;
      sort = sort && sort.c === c ? (sort.dir > 0 ? { c: c, dir: -1 } : null) : { c: c, dir: 1 };
      render(false);
      var b = thead.querySelector('button.sort[data-c="' + c + '"]');
      if (b) b.focus();
      say(
        sort
          ? "按「" + model.cols[c] + "」" + (sort.dir > 0 ? "升序" : "降序") + "，" + view.length + " 行"
          : "取消排序",
      );
    }
  });
  thead.addEventListener("dblclick", function (e) {
    var t = e.target.closest("button.sort");
    if (t) {
      e.preventDefault();
      renameCol(+t.dataset.c);
    }
  });
  thead.addEventListener("input", function (e) {
    var t = e.target;
    if (t.dataset.f == null) return;
    var c = +t.dataset.f;
    if (t.value.trim()) filters[c] = t.value;
    else delete filters[c];
    computeView();
    renderBody();
    renderFoot();
    renderInfo();
  });
  q.addEventListener("input", function () {
    query = q.value;
    computeView();
    renderBody();
    renderFoot();
    renderInfo();
  });

  tbody.addEventListener("click", function (e) {
    var x = e.target.closest("button[data-delrow]");
    if (x) {
      delRow(+x.dataset.delrow);
      return;
    }
    var td = e.target.closest("td[data-r]");
    if (!td || td.classList.contains("ed")) return;
    act = { r: view.indexOf(+td.dataset.r), c: +td.dataset.c };
    td.focus();
  });
  tbody.addEventListener("dblclick", function (e) {
    var td = e.target.closest("td[data-r]");
    if (td && !td.classList.contains("ed")) beginEdit(td);
  });
  tbody.addEventListener("focusin", function (e) {
    var td = e.target.closest("td[data-r]");
    if (td && !editing) act = { r: view.indexOf(+td.dataset.r), c: +td.dataset.c };
  });
  tbody.addEventListener("focusout", function (e) {
    if (editing && e.target === editing.input) endEdit(true);
  });
  tbody.addEventListener("keydown", function (e) {
    var mod = e.metaKey || e.ctrlKey;
    if (editing) {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        endEdit(true);
        move(e.shiftKey ? -1 : 1, 0);
      } else if (e.key === "Tab") {
        e.preventDefault();
        endEdit(true);
        move(0, e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        endEdit(false);
        focusCell(act.r, act.c);
      }
      return;
    }
    var td = e.target.closest("td[data-r]");
    if (!td) return;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      doUndo();
      return;
    }
    if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
      e.preventDefault();
      doRedo();
      return;
    }
    if (mod) return; // 复制、粘贴交给 copy / paste 事件
    switch (e.key) {
      case "ArrowUp":
        e.preventDefault();
        move(-1, 0);
        return;
      case "ArrowDown":
        e.preventDefault();
        move(1, 0);
        return;
      case "ArrowLeft":
        e.preventDefault();
        move(0, -1);
        return;
      case "ArrowRight":
        e.preventDefault();
        move(0, 1);
        return;
      case "Tab":
        e.preventDefault();
        move(0, e.shiftKey ? -1 : 1);
        return;
      case "Enter":
      case "F2":
        e.preventDefault();
        beginEdit(td);
        return;
      case "Backspace":
      case "Delete":
        e.preventDefault();
        if (setCell(+td.dataset.r, +td.dataset.c, "", true)) {
          td.textContent = "";
          renderFoot();
          renderInfo();
        }
        return;
    }
    if (e.key.length === 1 && !e.altKey && !e.isComposing) {
      e.preventDefault();
      beginEdit(td, e.key);
    }
  });
  // 输入法：在单元格上直接开始拼音输入时，先进编辑框再让输入法接着打
  tbody.addEventListener("compositionstart", function (e) {
    var td = e.target.closest && e.target.closest("td[data-r]");
    if (td && !editing) beginEdit(td, "");
  });
  // 焦点在单元格上，或者哪儿都不在（点了空白处）时，复制粘贴对着当前单元格
  function onCells() {
    var a = document.activeElement;
    return !editing && (!a || a === document.body || a.matches("td[data-r]"));
  }
  document.addEventListener("copy", function (e) {
    if (!onCells()) return;
    var r = view[act.r];
    if (r == null || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", model.rows[r][act.c] == null ? "" : model.rows[r][act.c]);
    e.preventDefault();
  });
  document.addEventListener("paste", function (e) {
    if (!onCells() || !e.clipboardData) return;
    var t = e.clipboardData.getData("text/plain");
    if (!t) return;
    e.preventDefault();
    pasteBlock(t);
  });
  document.addEventListener("keydown", function (e) {
    var mod = e.metaKey || e.ctrlKey;
    if (!mod || editing) return;
    var inField = e.target && e.target.matches && e.target.matches("input,textarea");
    if (inField) return;
    if (!e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      doUndo();
    } else if (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z")) {
      e.preventDefault();
      doRedo();
    }
  });

  bAddRow.addEventListener("click", function () {
    addRow();
  });
  bAddCol.addEventListener("click", addCol);
  bUndo.addEventListener("click", doUndo);
  bRedo.addEventListener("click", doRedo);
  bImport.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileIn.click();
    }
  });
  fileIn.addEventListener("change", function () {
    var f = fileIn.files && fileIn.files[0];
    fileIn.value = "";
    if (!f) return;
    f.arrayBuffer().then(
      function (buf) {
        var text;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
        } catch (e) {
          text = new TextDecoder("gb18030").decode(buf);
        }
        var m = fromRows(parseCsv(text, /\.tsv$/i.test(f.name) ? "\t" : null));
        replaceAll(m, "导入 " + f.name);
        say("导入了 " + f.name + "，" + m.rows.length + " 行，" + UNDO + " 撤销");
      },
      function (e) {
        say("读不了这个文件：" + e);
      },
    );
  });
  bExport.addEventListener("click", function () {
    var name = (cfg.title || "表格").replace(/[\\/:*?"<>|]/g, "_") + ".csv";
    // 带 BOM，Excel 打开中文不乱码
    c2.download(name, "﻿" + toCsv(model), "text/csv").then(
      function (r) {
        setSave(r && r.cancelled ? "没导出" : r && r.path ? "已导出到 " + r.path : "已导出");
      },
      function (e) {
        setSave("导出没成功：" + (e && e.message ? e.message : e));
      },
    );
  });
  bReset.addEventListener("click", function () {
    var op = snapshotOp("还原成 v" + N);
    model = fromSource();
    op.after = copy(model);
    push(op);
    dirty = false;
    scheduleSave();
    render(false);
    say("已还原成 v" + N + " 原样，" + UNDO + " 撤销");
  });

  // ---------- 载入 ----------
  function showForeign(m) {
    note.textContent = "";
    var when = m.at ? new Date(m.at).toLocaleString() : "";
    note.appendChild(
      el("span", {
        text:
          "这里有在 v" +
          m.base +
          " 上做的编辑（" +
          m.rows.length +
          " 行" +
          (when ? "，" + when : "") +
          "）。现在显示的是 v" +
          N +
          " 原样；在这版上一改，那份编辑会挪到备份。",
      }),
    );
    var use = el("button", { type: "button", text: "改用那份编辑" });
    use.addEventListener("click", function () {
      var op = snapshotOp("改用 v" + m.base + " 的编辑");
      model = normalize(copy(m));
      model.base = N;
      foreign = null;
      note.hidden = true;
      commitSnap(op);
      render(false);
    });
    note.appendChild(use);
    note.hidden = false;
  }

  function start() {
    render(false);
    setSave("读取中…");
    c2.storage.get(KEY).then(
      function (s) {
        if (valid(s)) {
          stored = s;
          if (s.base === N) {
            model = normalize(copy(s));
            dirty = true;
            setSave("有编辑（基于 v" + N + "）");
          } else {
            foreign = s;
            showForeign(s);
            setSave("v" + N + " 原样");
          }
        } else setSave("v" + N + " 原样");
        render(false);
        focusCell(0, 0);
        window.dispatchEvent(new CustomEvent("c2sheet:ready"));
      },
      function (e) {
        setSave("读不到存的编辑：" + (e && e.message ? e.message : e));
        window.dispatchEvent(new CustomEvent("c2sheet:ready"));
      },
    );
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  // 给测试和宿主看的只读接口
  Object.defineProperty(window, "c2sheet", {
    value: Object.freeze({
      model: function () {
        return copy(model);
      },
      view: function () {
        return view.slice();
      },
      dirty: function () {
        return dirty;
      },
      csv: function () {
        return toCsv(model);
      },
      parse: parseCsv,
      flush: function () {
        clearTimeout(saveTimer);
        flush();
      },
    }),
  });
})();
