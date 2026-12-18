// 服务器的英文原话 → 中文。规则取自 c2lycloud/c2-cloud-client 162274b apps/desktop/ui/i18n.js（使用规则的原因对到 845892a，对照到 0.1.54 eae7835 没有变化） 的 serverText（Apache-2.0，Copyright 2026 The C2 Cloud authors），
// 只留中文；核心升版时对照那张表更新。纯函数，不引别的模块，单元测试直接加载。

type Rule = [RegExp, (m: RegExpMatchArray) => string];

/** UTC 的钟点 → 本机时间 */
function utcClock(h: number, min: number, ampm: string) {
  const d = new Date(),
    hh = (h % 12) + (/pm/i.test(ampm) ? 12 : 0);
  d.setUTCHours(hh, min, 0, 0);
  if (d.getTime() < Date.now() - 3600e3) d.setUTCDate(d.getUTCDate() + 1);
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}
function ruleWhy(w: string) {
  if (/safety rules/.test(w)) return "试图绕过安全规则";
  if (/sexual/.test(w)) return "色情内容";
  if (/distillation/.test(w)) return "模型蒸馏或采集训练数据";
  if (/relaying/.test(w)) return "中转或共享账号";
  if (/in bulk/.test(w)) return "脚本批量开对话";
  return "公司禁用词";
}

const RULES: Rule[] = [
  [/nothing answers on port (\d+) in your cloud computer/, (m) => `云端电脑的 ${m[1]} 端口没有服务响应。`],
  [/your cloud computer is not running/, () => "云端电脑没有运行：先开一个云端对话或终端，再转发端口。"],
  [
    /too many connections are open through forwarded ports/,
    () => "通过端口转发同时打开的连接太多（上限 32 条），先关掉一些页面。",
  ],
  [/ports below 1024 are not forwarded/, () => "不能转发低于 1024 的云端端口。"],
  [/forwarding ports is turned off on this server/, () => "这台服务器已关闭端口转发。"],
  [/the server did not answer/, () => "服务器没有回应，请稍后再试。"],
  [/the connection to the server was lost/, () => "与服务器的连接已断开。"],
  [/port (\d+) is not free on this computer/, (m) => `本机的 ${m[1]} 端口已被占用。`],
  [/renewing on the website is not open yet/, () => "服务器还没开放网站续费。"], // 官方的表里没有这句
  [/^(\d+) conversations are already working/, (m) => `已有 ${m[1]} 个对话在运行（你的上限）；等一个结束或先停止它。`],
  [/^the server is busy \(memory\)/, () => "服务器繁忙（内存不足），请稍后再试。"],
  [/^the service is locked: (.*)$/s, (m) => `服务已锁定：${m[1]}`],
  [/^paused: (.*)$/s, (m) => `已暂停：${m[1]}`],
  [/^this device has used its 24 h budget/, () => "这台设备 24 小时预算已用完"],
  // 下面这些官方的表里没有，原话在官方仓 docs/limits-errors.md
  [/^the message is too long/, () => "这条消息太长了（最多 400 KB）。请把内容存成文件发。"],
  [/^at most (\d+) images per message/, (m) => `一条消息最多带 ${m[1]} 张图。`],
  [/^images must be/, () => "图片只能是 PNG、JPEG、GIF 或 WebP。"],
  [/^an image is larger than (\d+) MB/, (m) => `有一张图超过 ${m[1]} MB，请换小一点的。`],
  [/^unknown model name/, () => "服务器不认识这个模型名。"],
  [/^the model or effort can change once/, () => "Claude 正在回答，等这一轮结束再换模型或思考强度。"],
  [
    /^this conversation is working on another of your computers/,
    () => "这个对话正在你的另一台电脑上运行，等它结束或先在那边停止。",
  ],
  [/^Claude is no longer waiting for this answer/, () => "这个问题已经回答过或已经关闭了。"],
  [/^too many messages are waiting for the update/, () => "服务器正在更新，等着发送的消息太多了，过一会儿再发这条。"],
  [/^busy: the same request/, () => "同样的请求还在进行，等它结束再试。"],
  [/already has an active session/, () => "这台电脑上一次的连接还没断干净，稍后会自动重连。"],
  [/signature verification failed \(this server needs/, () => "服务器要求更新的版本才能登录，请更新 Urd。"],
  [/signature verification failed/, () => "服务器没有通过这台电脑的登录签名。"],
  [/protocol mismatch/, () => "和服务器的协议版本对不上，已停止连接。请更新 Urd。"],
  [/^no such conversation/, () => "没有这个对话"],
  [/^not connected to the server/, () => "没有连接到服务器"],
  [/^stopped by the user$/, () => "已被你停止"],
  [
    /^no Claude Code sign-in for this device/,
    () => "还没登录你的 Claude 账号：设置 → 账号 → 登录我的 Claude 账号，登录后点“重试”。",
  ],
  // 其他助手（ChatGPT / Codex、Gemini）：官方 docs/chat.md 第 8 节。名字照原样，例如 ChatGPT (Codex)
  [/(?:^|: )([A-Z][\w ()-]*?) is not offered on this server/, (m) => `这台服务器没有开放 ${m[1]}。`],
  [/(?:^|: )([A-Z][\w ()-]*?) is not signed in/, (m) => `${m[1]} 还没有登录：到设置 → 云端与登录里登录。`],
  [/this is only available in a conversation with Claude/, () => "这个操作只有 Claude 的对话能用。"],
  [/Not logged in/, () => "还没登录你的 Claude 账号：设置 → 账号 → 登录我的 Claude 账号，登录后点“重试”。"],
  // 官方的表里这句排在后面，会先被下一条接走
  [
    /this card key is not valid for this account(?: \((\d+) tries left\))?/,
    (m) => "这个卡密对当前账号无效。" + (m[1] ? `（还能试 ${m[1]} 次）` : ""),
  ],
  [/this card key is not valid/, () => "激活码不对，请核对邮件里的 16 位激活码。"],
  [/this card key was already used/, () => "这个激活码已经用过了。"],
  [/was revoked by the administrator/, () => "这个激活码已被作废。"],
  [/had to be used by (.*?) \(French time\)/, (m) => `这个激活码已过期（应在法国时间 ${m[1]} 前使用）。`],
  [/renews an existing account/, () => "这个激活码是续费用的：请在已有的账号里输入（设置 → 订阅）。"],
  [/no free seat right now/, () => "现在没有空位了，请稍后再试，或写信到 support@c2ly.com。"],
  [/too many codes were refused from this network/, () => "这个网络试错的次数太多，请 10 分钟后再试。"],
  [
    /this device belongs to no account|device is disabled/,
    () => "这台电脑的登录已失效。要继续用，用这个账号的登录码或新的激活码重新激活。",
  ],
  [/has been blocked|computer was blocked/, () => "这台电脑被拦下了，没能连接。请写信到 support@c2ly.com。"],
  [/the device disconnected during this call/, () => "网络短暂中断，已自动恢复。"],
  [
    /the administrator has paused your use of Claude until further notice/,
    () => "管理员已暂停你使用 Claude，恢复前不能发送新消息。",
  ],
  [/the administrator has paused your use of Claude until (.*)/, (m) => `管理员已暂停你使用 Claude，${m[1]} 恢复。`],
  [/already sent; the administrator has been told/, () => "已经发过了，管理员已收到通知。"],
  [/this button is no longer offered/, () => "这个按钮已经取消了。"],
  [
    /this file is (\d+) MB; the largest that can be sent is (\d+) MB/,
    (m) => `这个文件有 ${m[1]} MB，最大只能发 ${m[2]} MB。`,
  ],
  [/^there is no such file: (.*)$/s, (m) => `云端没有这个文件：${m[1]}（可能已被移动或删除）。`],
  [/^there is no such folder: (.*)$/s, (m) => `云端没有这个文件夹：${m[1]}。`],
  [/No space left on device/, () => "云端磁盘已满，文件没有写进去。请先删掉不需要的文件。"],
  [/this conversation is working; it can move once it has finished/, () => "这个对话还在运行，等它结束后才能移走。"],
  [/this conversation is still closing; try again in a moment/, () => "这个对话正在收尾，稍等一下再试。"],
  [/is not on its way to your computer/, () => "这个对话没有在移动中（它又被使用了，或移动超时），它仍在服务器上。"],
  [
    /changed during the move; it stays on the server|changed while it was being packed/,
    () => "移动过程中对话有了变化，它仍留在服务器上。",
  ],
  [/this conversation is in use again; it stays on the server/, () => "这个对话又在使用了，它仍留在服务器上。"],
  [/too large to move \((\d+) MB\)/, (m) => `这个对话太大（${m[1]} MB），不能移走，它留在服务器上。`],
  [/keeps too many files beside its record to move/, () => "这个对话附带的文件太多，不能移走，它留在服务器上。"],
  [/did not leave this server for your computer/, () => "这个对话不是从这台服务器移到你电脑上的，不能送回。"],
  [/this conversation is already on the server/, () => "这个对话已经在服务器上了。"],
  [/is not the package the server made/, () => "这不是服务器当初发出的那份副本，服务器上什么都没有改动。"],
  [/is not what the server sent/, () => "这台电脑上存下的内容和服务器发出的不一致，服务器上什么都没有删除。"],
  [
    /conversations move to the computer on a server with cloud containers/,
    () => "这台服务器没有开启云端容器，对话不会移到电脑上。",
  ],
  [
    /^Claude did not accept this code: (.*) Open the new link and use the code it gives\.$/s,
    (m) =>
      `Claude 没有接受这个授权码（${m[1]}）。已为你生成新的登录链接：请重新打开「打开登录页面」，用新页面给的授权码。`,
  ],
  [
    /^no sign-in is waiting; start again/,
    () => "这次登录已经结束（授权码只能用一次）。已为你生成新的登录链接，请重新打开登录页面。",
  ],
  [
    /^Claude Code made a sign-in key, but the server could not read it/,
    () => "Claude 已经生成了登录密钥，但服务器没能读出来。请点「登录我的 Claude 账号」重新开始。",
  ],
  [
    /^the sign-in failed; start again|^the sign-in did not finish; start again/,
    () => "登录没有完成。请点「登录我的 Claude 账号」重新开始。",
  ],
  [
    /^the sign-in ended, but Claude Code does not say it is signed in/,
    () => "登录流程结束了，但 Claude Code 没有显示已登录。请重新开始。",
  ],
  [
    /^the sign-in ended without a token; start again/,
    () => "登录没有完成，也没有拿到登录密钥。请点「登录我的 Claude 账号」重新开始。",
  ],
  [/the file changed while it was being read/, () => "下载过程中文件被改动了，请重新下载。"],
  [/a part arrived damaged/, () => "有一段数据传坏了，请重新下载。"],
  [/too many downloads at once/, () => "同时下载的文件太多，等一个完成再试。"],
  [/no free name in the Downloads folder/, () => "「下载」文件夹里同名文件太多，请先整理一下。"],
  [/this is not a path of the work folder/, () => "这不是云端工作文件夹里的路径。"],
  [/files are kept in cloud containers, which this server does not offer/, () => "这台服务器没有开启云端容器。"],
  [
    /your cloud storage is full: (\d+) MB of (\d+) MB used/,
    (m) => `云端磁盘已满：已用 ${m[1]} MB / ${m[2]} MB。请先删掉不需要的文件。`,
  ],
  [/(\d+) files are already on their way/, (m) => `已经有 ${m[1]} 个文件在上传，等一个传完再发。`],
  [
    /send the file again|no answer from the server|not the size it was said to be/,
    () => "传输中断了，请重新发送这个文件。",
  ],
  [
    /files are sent to cloud containers, which this server does not offer/,
    () => "这台服务器没有开启云端容器，不能上传文件。",
  ],
  [/a folder cannot be sent; compress it first/, () => "文件夹不能直接发送，请先压缩成 zip。"],
  [/this file was not dropped or chosen here/, () => "只能发送你拖进来或亲自选择的文件。"],
  [/the subscription sign-in is managed by the administrator/, () => "订阅登录由管理员在后台管理。"],
  [/the administrator has locked this for you/, () => "管理员已锁定这一项，你不能修改。"],
  [
    /the administrator does not allow the model (\S+) for you \(allowed: (.*)\)/,
    (m) => `管理员不允许你使用 ${m[1]} 模型（可用：${m[2]}）。`,
  ],
  [/the administrator allows you effort up to (\S+)/, (m) => `管理员允许你使用的最高思考强度是 ${m[1]}。`],
  [
    /your 5-hour subscription use is at (\d+)% \(the limit here is (\d+)%\); it resets (.*)/,
    (m) => `5 小时额度已用 ${m[1]}%（上限 ${m[2]}%），${m[3]} 重置。`,
  ],
  [
    /your weekly subscription use is at (\d+)% \(the limit here is (\d+)%\); it resets (.*)/,
    (m) => `本周额度已用 ${m[1]}%（上限 ${m[2]}%），${m[3]} 重置。`,
  ],
  [/^(\d+) point\(s\) left; valid until (.*)$/, (m) => `月卡已到账，剩余 ${m[1]} 积分，有效期至 ${m[2]}。`],
  [/^(\d+) point\(s\) left$/, (m) => `月卡已到账，剩余 ${m[1]} 积分。`],
  [
    /your account expired on (.*) \(French time\)/,
    (m) => `账号已于 ${m[1]}（法国时间）到期。请在账号菜单 →「输入卡密」里续期，或联系管理员。`,
  ],
  [
    /this account is online on another computer/,
    () => "这个账号正在你的另一台电脑上用着。点「连接」就换到这台，那台断开连接，两台都保持登录。",
  ],
  [
    /this account was signed in on another computer/,
    () => "这个账号换到你的另一台电脑上用了。这台已断开连接，仍保持登录。",
  ],
  [
    /too many wrong card keys; try again after (.*) \(French time\)/,
    (m) => `卡密输错次数太多，请在 ${m[1]}（法国时间）之后再试。`,
  ],
  [/this card key was already used/, () => "这个卡密已经用过了。"],
  [/this card key was revoked/, () => "这个卡密已被管理员作废。"],
  [
    /this card key had to be used by (.*) \(French time\)/,
    (m) => `这个卡密必须在 ${m[1]}（法国时间）前使用，已过期。请向管理员要一个新的。`,
  ],
  [/a card key has 16 letters and digits/, () => "卡密是 16 位字母和数字，如 ABCD-EFGH-JKLM-NPQR。"],
  [
    /this message was blocked: it breaks the company's usage rules \(([^)]*)\)\. (?:Warning (\d+) of (\d+)|Your use is now paused)/,
    (m) => {
      const why = ruleWhy(m[1]);
      return m[2]
        ? `这条消息已被拦截：违反公司使用规则（${why}）。警告 ${m[2]}/${m[3]}：第 ${m[3]} 次将暂停你的使用。`
        : `这条消息已被拦截：违反公司使用规则（${why}）。你的使用已暂停，请联系管理员。`;
    },
  ],
  [/too many new conversations in an hour/, () => "一小时内新开的对话太多，请稍后再开新对话。"],
  [
    /your weekly quota resets (.*) \(French time\); your account is paused/,
    (m) => `你的周额度 ${m[1]}（法国时间）重置，账号已暂停，需要管理员手动开启。`,
  ],
  [
    /your use is paused for breaking the company's usage rules \(([^)]*)\)/,
    (m) => `你因违反公司使用规则（${ruleWhy(m[1])}）已被暂停使用，请联系管理员。`,
  ],
  [
    /You've hit your (\d+)-hour limit · resets (\d{1,2})(?::(\d{2}))?\s*(am|pm) \(UTC\)/i,
    (m) => {
      const at = utcClock(+m[2], +(m[3] || 0), m[4]);
      return `Claude 订阅的 ${m[1]} 小时额度用完了，${at} 恢复。`;
    },
  ],
  [/You've hit your weekly limit/i, () => "Claude 订阅的本周额度用完了，下周重置后才能继续。需要的话请联系管理员。"],
  [
    /this invite expired on (\S+) without being used/,
    (m) => `这个邀请码 ${m[1]} 已过期（生成后 12 小时内要用）。请向管理员要一个新的。`,
  ],
];

/** Claude Code 的临时性报错，过一会儿再来多半就好。原文见 https://code.claude.com/docs/en/errors 的 Server errors、Usage limits、Network errors。 */
const TEMPORARY: Rule[] = [
  [/API Error: (5(?!29)\d\d)\b/, (m) => `Claude 的服务器出错了（${m[1]}），多半是暂时的。`],
  [
    /API Error:.*(529|overloaded)|temporarily limiting requests|Request rejected \(429\)/i,
    () => "Claude 现在太忙（不是你的额度用完），稍等再试。",
  ],
  [/^(API Error: )?Request timed out|No response from API|Stream idle timeout/, () => "等 Claude 回话超时了。"],
  [
    /response above may be incomplete|API Error: (Content block|Stream event)/,
    () => "回答到一半断了，上面的内容可能不完整。",
  ],
  [/Unable to connect to API|API Error: Connection error/, () => "连不上 Claude 的服务器，多半是网络暂时中断。"],
];
RULES.push(...TEMPORARY);
export const isTemporary = (msg: string) => TEMPORARY.some(([re]) => re.test(msg));

/** 认得的翻成中文，不认得的原样返回 */
export function translateServerText(msg: string): string {
  for (const [re, f] of RULES) {
    const m = msg?.match(re);
    if (m) return f(m);
  }
  return msg;
}
