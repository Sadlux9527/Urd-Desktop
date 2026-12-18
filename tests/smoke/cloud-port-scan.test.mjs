// 查端口的命令真跑一遍：监听表用假的（Mac 没有 /proc），后面的 HTTP 探测连真服务。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parsePortScan, portScan } from "../../src/cloud/port-scan.ts";

const listen = (server) => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server.address().port)));
const close = (server) =>
  new Promise((ok) => {
    server.close(ok);
    server.closeAllConnections?.();
  });
const hex = (port) => port.toString(16).toUpperCase().padStart(4, "0");
const run = (command) =>
  new Promise((ok, bad) => execFile("/bin/sh", ["-c", command], (e, out) => (e ? bad(e) : ok(out))));

test("只认出在监听、会答网页的端口；已经知道的不再去连", { skip: process.platform === "win32" }, async () => {
  let hits = 0;
  const web = createServer((_, res) => {
    hits++;
    res.end("<h1>hi</h1>");
  });
  const db = createTcp((s) => s.destroy());
  const dir = mkdtempSync(join(tmpdir(), "urd-ports-"));
  try {
    const [webPort, dbPort] = [await listen(web), await listen(db)];
    const row = (port, st) =>
      `   0: 0100007F:${hex(port)} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 123 1\n`;
    const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
    // 同一个端口 v4、v6 各一行；01 是已经连上的，不是监听；80 在 1024 以下，转发不了
    writeFileSync(join(dir, "tcp"), head + row(webPort, "0A") + row(dbPort, "0A") + row(40001, "01") + row(80, "0A"));
    writeFileSync(
      join(dir, "tcp6"),
      head +
        `   0: 00000000000000000000000000000000:${hex(webPort)} 00000000000000000000000000000000:0000 0A 0:0 0:0 0 1000 0 1 1\n`,
    );

    assert.deepEqual(parsePortScan(await run(portScan([], dir))), [webPort]);
    assert.equal(hits, 1);
    assert.deepEqual(parsePortScan(await run(portScan([webPort], dir))), [webPort]);
    assert.equal(hits, 1);
  } finally {
    await Promise.all([close(web), close(db)]);
    rmSync(dir, { recursive: true });
  }
});
