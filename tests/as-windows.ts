// 让这个测试文件里的界面以为自己跑在 Windows 上。src/paths.ts 加载时就读 navigator.platform，所以要在应用模块之前 import。
Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
