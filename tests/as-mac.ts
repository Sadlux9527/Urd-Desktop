// 让这个测试文件里的界面以为自己跑在 macOS 上（Windows 上的 Chromium 默认报 Win32）。要在应用模块之前 import。
Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
