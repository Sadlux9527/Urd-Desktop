// 把修过的 bug 一个个放回去，看测试还认不认得出来：pnpm faults [只跑名字含这个词的]
// 在临时副本里做，不动工作区。tests/faults/*.patch 开头三行写着是哪个 bug、跑哪个测试文件、哪一项该变红。
// 加一个：在工作区把修好的地方改坏，git diff -U1 存成 .patch，补上开头三行，再把工作区还原。
import { execFileSync, spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { run } from 'node:test';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { env, root, win } from './coretest.mjs';

const dir = join(root, 'tests/faults'), only = process.argv[2] ?? '';
const field = (text, name) => { const m = new RegExp(`^${name}：(.+)$`, 'm').exec(text); if (!m) throw new Error(`缺「${name}：」这一行`); return m[1].trim(); };
const faults = readdirSync(dir).filter((f) => f.endsWith('.patch') && f.includes(only)).map((f) => {
  const text = readFileSync(join(dir, f), 'utf8');
  return { f, path: join(dir, f), bug: field(text, 'bug'), file: field(text, '测试'), name: field(text, '变红') };
});
if (!faults.length) { console.log(`没有名字含「${only}」的补丁`); process.exit(1); }

// 工作区现在的样子，包括还没提交的；不进 git 的（构建产物、依赖）不带
const copy = mkdtempSync(join(tmpdir(), 'urd-faults-'));
const sh = (cmd, args) => spawnSync(cmd, args, { cwd: copy, env, encoding: 'utf8', shell: win && cmd === 'pnpm', maxBuffer: 1 << 28 });
/** 跑一个测试文件，返回 { 测试名: 每种引擎里过没过 } */
async function results(file) {
  // 直接读 node:test 事件，只有指定测试真的执行并失败才算认出了补丁。
  if (file.endsWith('.test.mjs')) {
    const by = {};
    let stderr = '';
    for await (const { type, data } of run({ files: [join(copy, file)], cwd: copy })) {
      if (type === 'test:stderr') stderr += data.message;
      if (data.details?.type === 'suite') continue;
      if ((type === 'test:pass' || type === 'test:fail') && !data.skip && !data.todo) {
        (by[data.name] ??= []).push(type === 'test:pass');
      }
    }
    if (stderr && !Object.values(by).some(passed)) console.error(stderr.slice(-2000));
    return by;
  }
  rmSync(join(copy, 'out.json'), { force: true });
  const r = sh('pnpm', ['exec', 'vitest', 'run', file, '--reporter=json', '--outputFile=out.json']);
  if (!existsSync(join(copy, 'out.json'))) throw new Error(`测试没跑起来：\n${(r.stdout + r.stderr).slice(-2000)}`);
  const by = {};
  for (const f of JSON.parse(readFileSync(join(copy, 'out.json'), 'utf8')).testResults) for (const t of f.assertionResults) (by[t.title] ??= []).push(t.status === 'passed');
  return by;
}
const passed = (l) => l?.length > 0 && l.every(Boolean);

let bad = 0;
try {
  for (const f of new Set(execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0'))) {
    if (!f || !existsSync(join(root, f))) continue;
    mkdirSync(dirname(join(copy, f)), { recursive: true });
    copyFileSync(join(root, f), join(copy, f), constants.COPYFILE_FICLONE);
  }
  const i = sh('pnpm', ['install', '--frozen-lockfile', '--prefer-offline']);
  if (i.status) throw new Error(`装依赖失败：\n${(i.stdout + i.stderr).slice(-2000)}`);

  // 没改坏的时候要是绿的，不然后面变红说明不了什么
  const clean = {};
  for (const { file } of faults) clean[file] ??= await results(file);
  for (const x of faults) {
    const say = (ok, why) => { if (!ok) bad++; console.log(`${ok ? '✔' : '✖'} ${x.bug}\n    ${why}`); };
    if (!passed(clean[x.file][x.name])) { say(false, `${x.file} 里的「${x.name}」${clean[x.file][x.name] ? '没改坏就已经是红的' : '不存在'}`); continue; }
    const on = sh('git', ['apply', x.path]);
    if (on.status) { say(false, `补丁打不上了，${x.f} 要照现在的代码重做：\n${on.stderr.trim()}`); continue; }
    try {
      const now = (await results(x.file))[x.name];
      if (!now?.length) say(false, `改坏以后「${x.name}」没跑到，多半是整个文件报错了，不算认出来`);
      else say(!passed(now), passed(now) ? `改坏以后「${x.name}」还是绿的，这个 bug 再出现不会被发现` : `「${x.name}」变红了${now.some(Boolean) ? `（${now.length} 种引擎里的 ${now.filter((v) => !v).length} 种）` : ''}`);
    } finally {
      const off = sh('git', ['apply', '-R', x.path]);
      if (off.status) throw new Error(`${x.f} 撤不回来：${off.stderr}`);
    }
  }
} finally { rmSync(copy, { recursive: true, force: true }); }
console.log(bad ? `\n${bad} 个没通过` : `\n${faults.length} 个都认得出来`);
process.exit(bad ? 1 : 0);
