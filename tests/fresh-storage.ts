// 每个测试文件开头清掉浏览器存储，免得上一个文件留下的缓存决定这个文件怎么跑。
// vitest 浏览器模式里，同一个页面上的测试文件一个接一个跑，共用 localStorage、sessionStorage 和 IndexedDB；
// 并行的页面各有自己的 BrowserContext，存储互不相干，所以这里清空不会碰到别的文件。
// 放在 setupFiles 里：在测试文件 import 应用模块之前跑，store 初始化时读到的就是空的。
// 例：agent-quota 留下 c2-refresh-usage（me: "m1"），conv-move 里推 c2ly-usage 时账号看起来没变，不去加载本机对话。
localStorage.clear();
sessionStorage.clear();
for (const { name } of await indexedDB.databases()) {
  if (!name) continue;
  await new Promise<void>((done, fail) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => done();
    req.onerror = () => fail(req.error);
  });
}
