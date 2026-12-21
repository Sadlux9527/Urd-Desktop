# 在自己的 Windows 电脑上跑测试

CI 每次推送都会在 `windows-latest` 上跑 `pnpm verify`。这份说明用于在 Windows 真机上跑同样的测试，以及 CI 覆盖不到的冒烟和手动检查。命令都在 PowerShell 里运行。

## 1. 装工具

| 工具 | 版本 | 说明 |
| --- | --- | --- |
| Git | 任意新版 | 换行由仓库里的 `.gitattributes` 管，不用改 Git 设置 |
| Node.js | 24 | 版本写在 `.node-version`；用 fnm 这类工具会自己切过去，版本不对 `pnpm install` 会提醒 |
| pnpm | 任意 10.x | 用 `npm i -g pnpm@10` 装。仓库定的版本在 `package.json` 的 `packageManager`，pnpm 会自己换成那一版 |
| Rust | 由仓库定 | 用 rustup 安装，工具链选 `x86_64-pc-windows-msvc`。版本写在 `rust-toolchain.toml`，在仓库里第一次运行 cargo 前先 `rustup install` |
| Visual Studio 2022 Build Tools | — | 勾选「使用 C++ 的桌面开发」，带 Windows SDK |
| WebView2 运行时 | — | Windows 11 自带；Windows 10 没有的话去微软官网装 Evergreen 版 |

装完开一个新的 PowerShell，确认 `node -v`、`pnpm -v`、`cargo -V` 都有输出。

## 2. 拉仓库、装依赖

```powershell
git clone https://github.com/Sadlux9527/Urd-Desktop.git
cd Urd-Desktop
rustup install
pnpm install --frozen-lockfile
pnpm exec playwright install webkit chromium
```

文本文件检出来都是 LF，和 Mac 上一样（`.gitattributes` 定的，不受 `core.autocrlf` 影响）。`tests/faults/*.patch` 要原样打到源码上，换行不一致 `git apply` 会对不上。编辑器在 Windows 上新建的 CRLF 文件，提交时 Git 会自动转成 LF。

## 3. 跑测试

```powershell
pnpm test          # 类型检查、Node 测试、WebKit 单元测试和两种引擎的界面测试
pnpm test:windows  # 一次执行 verify、1 轮 test:repeat、全部 faults（含真实 Git 的快照测试）
pnpm verify        # 全部；第一次要从头编 Rust，比较久
pnpm test:repeat   # 连接、重连、发件箱相关的测试连跑 10 轮，抓偶发失败
pnpm faults        # 把修过的 bug 放回去，看测试能不能发现
```

`pnpm verify` 依次跑：类型检查和前端测试 → Rust 测试 → 构建 coretest → 双窗口冒烟 → 两项端到端。最后两项要用到假官方程序和凭据隔离，目前只有 macOS 版，在 Windows 上显示「跳过」，这是正常的。

每一步的输出在 `tmp\verify\`，失败时这里还有截图。

`pnpm bench`（性能）和 `pnpm soak`（长跑）目前只有 macOS 版，在 Windows 上会直接提示后退出。

coretest 的标识是 `io.urd.desktop.coretest`，单实例锁和设置文件（`%APPDATA%\C2Refresh\core-prefs.<标识>.json`）都和正式版分开，已安装的 Urd Desktop 开着也能跑，不用退出。

## 4. 原生冒烟页（PDF、OCR、文件读写）

这一项不在 `pnpm verify` 里，和 GitHub 上手动触发的 `smoke-windows` 工作流做的是同一件事。按正式版标识编的话，已安装的 Urd Desktop 开着时会被单实例锁挡掉，所以用 `--config` 把标识临时换成 `io.urd.desktop.smoke`，不用退出 Urd。这样会覆盖 `src-tauri\target\debug\urd-desktop.exe`，跑完要重新编一次 coretest（`pnpm verify` 会编）。

```powershell
'{"identifier":"io.urd.desktop.smoke"}' | Set-Content -Encoding ascii tmp\smoke-id.conf.json
$env:C2DESK_SMOKE = "1"
pnpm.cmd tauri build --config tmp\smoke-id.conf.json --debug --no-bundle -- --locked
Remove-Item Env:C2DESK_SMOKE

New-Item -ItemType Directory -Force "$env:TEMP\c2doc" | Out-Null
Copy-Item tests\smoke\samples\* "$env:TEMP\c2doc"

$env:C2DESK_START = "tests/smoke/index.html"
.\src-tauri\target\debug\urd-desktop.exe
Remove-Item Env:C2DESK_START
```

窗口里会自己跑完一遍，结果写在 `%APPDATA%\C2Refresh\test\smoke.json`（找不到就看 `%LOCALAPPDATA%` 下同名路径），最后一行是 `"done": true` 就是跑完了，逐项看有没有失败。中文 OCR 需要系统装了中文识别包；中文版 Windows 一般自带，英文系统可以用管理员 PowerShell 装：

```powershell
Add-WindowsCapability -Online -Name "Language.OCR~~~zh-CN~0.0.1.0"
```

## 5. 只有真机能看的地方

自动测试过了以后，用 coretest（`src-tauri\target\debug\urd-desktop.exe`，`pnpm verify` 已经编好）或正式安装包，用测试账号手动看一遍：

1. 首次打开：隐私条款 → 激活 → 上线。
2. 官方 C2 Cloud 在运行时的接管：选「先不接管」后官方仍在线；再点接管，官方退出、Urd 连上。
3. 凭据存在 Windows 凭据管理器里，重启后不用重新激活。
4. 对话归档写到一半时结束进程，重启后能恢复；每日备份能还原。
5. 本机终端、`git` 相关面板（改动、PR 标记）能用，路径里有中文或空格也正常。
6. 拖文件到输入框、粘贴图片、扫描件 PDF 识别。
7. 高 DPI（125%、150% 缩放）下界面不糊、不错位；输入法候选框位置正确。

## 6. 反馈结果

把下面这些发回来就够了：

- `pnpm verify` 最后打印的那张表（每一步 ✔ / ✖ 和用时）。
- 失败的那一步在 `tmp\verify\` 里对应的 `.log` 和截图。
- 冒烟页的 `smoke.json`。
- 手动检查里不对的地方，附截图。

发之前看一眼日志：测试只用临时生成的假账号和假凭据，但手动检查用过真账号的话，截图里可能有账号名或对话内容。
