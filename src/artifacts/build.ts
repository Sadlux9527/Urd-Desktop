// 把一段源码变成成品页面（整页 HTML 文本），放进 <iframe sandbox="allow-scripts" srcdoc> 显示。
// srcdoc + sandbox 的页面 origin 是 null，无法直接访问原生通道；页面开头加一条 CSP：可以连外网（https/wss、本机端口）、加载外部脚本/图片/字体，
// 但读不到 C2 自己的界面文件（tauri://、相对路径都不放），也走不了 ipc://。
//   html      原样，开头插 CSP 和运行时
//   svg       包一层居中的页面
//   markdown  用聊天里同一套 markdown.ts 渲染
//   jsx/tsx   sucrase 转成 JS（懒加载），跑在内联的 React 19 上，默认导出的组件挂到 #root
//   sheet     源码是 CSV，内联 sheet-runtime.js 渲染成可编辑表格；编辑存 data.json 的 "sheet" 键
import runtimeJs from "./frame-runtime.js?raw";
import sheetJs from "./sheet-runtime.js?raw";
import { md } from "../markdown";
import type { ArtKind } from "./store";
export { kindOfLang, KIND_LABEL } from "./kind";

export const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data: https: http://localhost:* http://127.0.0.1:*",
  "style-src 'unsafe-inline' blob: data: https:",
  "img-src blob: data: https: http:",
  "font-src blob: data: https:",
  "media-src blob: data: https: http:",
  "worker-src blob: https:",
  "connect-src https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
  "frame-src https: http://localhost:* http://127.0.0.1:*",
  "form-action https:",
  "base-uri 'none'",
].join("; ");

/** 内联进 <script> 的文字：挡住提前结束 script 的写法。 */
const inlineJs = (s: string) => s.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let reactJs: Promise<string> | null = null;
const loadReact = () =>
  (reactJs ??= import("./vendor/react.iife.js?raw")
    .then((m) => m.default)
    .catch((e) => {
      reactJs = null;
      throw e;
    }));
let sucrase: Promise<typeof import("sucrase")> | null = null;
const loadSucrase = () =>
  (sucrase ??= import("sucrase").catch((e) => {
    sucrase = null;
    throw e;
  }));

export interface BuildOpts {
  token: string;
  id: string;
  title: string;
  /** 单独在浏览器打开：没有宿主，c2.storage 用 localStorage，先放 data 快照 */
  standalone?: boolean;
  data?: Record<string, unknown>;
  /** 项目设计规范生成的 :root 变量（阶段 3），放在成品自己的样式之前，成品可以覆盖 */
  design?: { css: string; v: number } | null;
  /** 第几版（表格用来判断存的编辑是不是在这版上做的） */
  version?: number;
  /** 装成 App：c2.* 交给 App 自己的外壳 */
  app?: boolean;
}

function head(o: BuildOpts, react = false): string {
  const cfg = {
    token: o.token,
    id: o.id,
    react,
    standalone: !!o.standalone,
    app: !!o.app,
    data: o.standalone ? (o.data ?? {}) : undefined,
  };
  const design = o.design?.css
    ? `<style data-c2-design="v${o.design.v}">${o.design.css.replace(/<\/(style)/gi, "<\\/$1")}</style>`
    : "";
  return (
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escAttr(CSP)}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<script>window.__C2ART__=${inlineJs(JSON.stringify(cfg))};\n${inlineJs(runtimeJs)}</script>` +
    design
  );
}

const BASE_CSS = `:root{color-scheme:light dark}html,body{margin:0}body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif}`;
const MD_CSS =
  BASE_CSS +
  `.md{max-width:760px;margin:0 auto;padding:24px 28px 48px}
.md h1,.md h2,.md h3{line-height:1.3;margin:1.4em 0 .5em}.md h1{font-size:1.7em}.md h2{font-size:1.35em}.md h3{font-size:1.12em}
.md pre{padding:10px 12px;border-radius:8px;background:rgba(127,127,127,.12);overflow:auto;font-size:13px}
.md code{font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}.md :not(pre)>code{padding:1px 4px;border-radius:4px;background:rgba(127,127,127,.14)}
.md table{border-collapse:collapse;margin:1em 0}.md th,.md td{border:1px solid rgba(127,127,127,.35);padding:5px 9px}
.md blockquote{margin:1em 0;padding:0 1em;border-left:3px solid rgba(127,127,127,.4);opacity:.85}.md img{max-width:100%}
.md .code-bar{display:none}`;

/** HTML 成品：由宿主固定生成文档头与首个生效 CSP，绝不依赖正则在源码里找 <head>（防止注释包裹绕过 CSP）。 */
function wrapHtml(src: string, o: BuildOpts): string {
  const h = head(o);
  const noComments = src.replace(/<!--[\s\S]*?-->/g, "");
  const isFullDoc = /<(?:!doctype|html|head|body)\b/i.test(noComments);
  if (!isFullDoc) {
    return `<!doctype html><html><head>${h}<title>${escHtml(o.title)}</title><style>${BASE_CSS}</style></head><body>${src}</body></html>`;
  }
  const stripped = src.replace(/^\s*<!doctype[^>]*>\s*/i, "");
  return `<!doctype html><html><head>${h}</head>${stripped}`;
}

const page = (o: BuildOpts, css: string, body: string, react = false) =>
  `<!doctype html><html><head>${head(o, react)}<title>${escHtml(o.title)}</title><style>${css}</style></head><body>${body}</body></html>`;

/** JSX/TSX 转成 CommonJS 形式的 JS；出错时抛出带行号的说明。 */
export async function transpile(kind: "jsx" | "tsx", src: string): Promise<string> {
  const { transform } = await loadSucrase();
  try {
    return transform(src, {
      transforms: kind === "tsx" ? ["typescript", "jsx", "imports"] : ["jsx", "imports"],
      jsxPragma: "React.createElement",
      jsxFragmentPragma: "React.Fragment",
      production: true,
      filePath: kind === "tsx" ? "App.tsx" : "App.jsx",
    }).code;
  } catch (e) {
    throw new Error("转换 " + kind.toUpperCase() + " 失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

// 组件代码跑在一个小的 CommonJS 外壳里：只认 react、react-dom、react-dom/client 三个模块
const MOUNT_HEAD = `(function(){var R=window.C2React;var mods={"react":R.React,"react-dom":R.ReactDOM,"react-dom/client":R.ReactDOMClient};
function require(n){var m=mods[n];if(!m)throw new Error("成品里不能用「"+n+"」：C2 只带了 react 和 react-dom");return m;}
var module={exports:{}},exports=module.exports;var React=R.React;var __C2App=null;
var __c2Err=window.__C2ReactError;delete window.__C2ReactError;
try{(function(require,module,exports,React){
`;
const MOUNT_TAIL = `
;try{__C2App=typeof App!=="undefined"?App:null;}catch(e){}})(require,module,exports,React);}catch(e){__c2Err(e);return;}
var ex=module.exports,C=ex&&ex.__esModule?ex.default:null;
if(typeof C!=="function"&&ex){for(var k in ex){if(typeof ex[k]==="function"){C=ex[k];break;}}}
if(typeof C!=="function")C=__C2App;
if(typeof C!=="function"){window.dispatchEvent(new ErrorEvent("error",{message:"没找到要显示的组件：请 export default 一个 React 组件"}));return;}
R.ReactDOMClient.createRoot(document.getElementById("root"),{onUncaughtError:__c2Err}).render(R.React.createElement(C));})();`;

export async function buildPage(kind: ArtKind, source: string, o: BuildOpts): Promise<string> {
  switch (kind) {
    case "html":
      return wrapHtml(source, o);
    case "svg":
      return page(
        o,
        BASE_CSS +
          "html,body{height:100%}body{display:grid;place-items:center}body>svg{max-width:100%;max-height:100vh;height:auto}",
        source.replace(/^\s*<\?xml[^>]*>\s*/i, ""),
      );
    case "markdown": {
      return page(o, MD_CSS, `<article class="md">${md(source)}</article>`);
    }
    case "jsx":
    case "tsx": {
      const [react, js] = await Promise.all([loadReact(), transpile(kind, source)]);
      return page(
        o,
        BASE_CSS + "#root{min-height:100vh}",
        `<div id="root"></div><script>${inlineJs(react)}</script><script>${MOUNT_HEAD}${inlineJs(js)}${MOUNT_TAIL}</script>`,
        true,
      );
    }
    case "sheet": {
      const cfg = { version: o.version ?? 1, source, title: o.title };
      return page(o, "", `<script>window.__C2SHEET__=${inlineJs(JSON.stringify(cfg))};\n${inlineJs(sheetJs)}</script>`);
    }
  }
}

export const newToken = () => {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};
