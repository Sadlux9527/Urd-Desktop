// 改连接、重连、发件箱、多窗口同步之后用：把相关测试连跑几轮（pnpm test:repeat [轮数]，默认 10），
// 把偶发失败在提交前打出来。不重试；哪一轮哪一项红了就停下，打出那一次的输出。不放进 pnpm verify。
import { join } from 'node:path';
import { root, step } from './coretest.mjs';

const rounds = Number(process.argv[2] ?? 10);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error('轮数要是正整数，例如 pnpm test:repeat 20');
const tests = [
  ['连接、事件和多窗口（node）', 'node', ['--experimental-strip-types', '--test', 'tests/smoke/core-events.test.mjs', 'tests/smoke/core-conn.test.mjs',
    'tests/smoke/popout-cloud.test.mjs', 'tests/smoke/popout-requests.test.mjs']],
  ['store', 'pnpm', ['exec', 'vitest', 'run', 'tests/unit/store.test.ts']],
  ['发送、分叉、重连和多窗口（两个浏览器）', 'pnpm', ['exec', 'vitest', 'run',
    'tests/ui/send.test.tsx', 'tests/ui/goal-outbox.test.tsx', 'tests/ui/fork.test.tsx',
    'tests/ui/core-recovery.test.tsx', 'tests/ui/popout-account.test.tsx', 'tests/ui/split-history-send.test.tsx',
    'tests/ui/account-isolation.test.tsx', 'tests/ui/agent-quota.test.tsx', 'tests/ui/turn-files.test.tsx']],
  ['内核登录和重连（Rust）', 'cargo', ['test', '--locked', '--lib', 'c2::tests'], { cwd: join(root, 'src-tauri') }],
];

const t0 = Date.now();
for (let i = 1; i <= rounds; i++) {
  for (const [name, cmd, args, opt = {}] of tests) {
    let out = '';
    const good = await step(cmd, args, { ...opt, quiet: true, write: (d) => { out += d; } });
    if (!good) {
      console.log(out);
      console.log(`\n✖ 第 ${i} 轮「${name}」没通过（前面 ${i - 1} 轮都过了）`);
      process.exit(1);
    }
  }
  console.log(`✔ 第 ${i}/${rounds} 轮（${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
}
console.log(`✔ ${rounds} 轮全过`);
