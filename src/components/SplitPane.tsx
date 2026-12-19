// 顺序 10：右侧分屏对话窗格（独立时间线、独立实时流、会话切换弹层、互换左右、紧凑单行发送框）。
import { ChevronDownIcon, CloseIcon, EnterIcon, FolderIcon, SwapIcon } from "./icons";
import { WaitDots } from "./WaitDots";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { baseName, keys } from "../paths";
import { useC2 } from "../store";
import { useUiPrefs } from "../ui-prefs";
import { draftBucketOf, useDrafts } from "../drafts";
import { codeWrap } from "../markdown";
import { AnswerBody } from "./AnswerBody";
import { Outbox } from "./Outbox";
import { Steps } from "./Steps";
import { Sweep } from "./Motion";
import { CardView } from "./Cards";
import { PopItem, Popover, menuKeys } from "./ui";
import { recheckLocalImages } from "../localpath";
import { useLocalLinks } from "./LocalLinks";
import { splitMessage } from "../attach/format";
import { SentAttachments } from "./Attach";
import { FileCard, GuestCard, LocalNote, NoteRow, ResumeNote, UploadTags, useSendBackEarly } from "./Cloud";
import { listTitle } from "../title";
import { agentName, isOtherAgent } from "../cloud/agents";
import { SelectionBar } from "./SelectionBar";
import { answerPick, quoteToSplit } from "../quote";
import { keepRow, pinBlock, pinRow } from "../chat-scroll";
import { useEscStop } from "../esc-stop";
import { centerFindHit, type FindHostProps, type FindStep } from "../chat-find";
import { ChatFind } from "./ChatFind";
import { useGrowFallback } from "./Composer";

export function SplitPane({ findRequest, closeFind }: FindHostProps = {}) {
  const s = useC2(
    useShallow((st) => ({
      id: st.splitSession,
      items: st.splitItems,
      hasMore: st.splitHasMore,
      loading: st.splitLoading,
      historyError: st.splitHistoryError,
      sessions: st.sessions,
      conn: st.conn,
      current: st.current,
      activeAccount: st.prefs.active,
    })),
  );
  const viewMode = useUiPrefs((st) => st.viewMode);
  const { openSplit, closeSplit, swapSplit, loadOlderSplit, reloadHistory, sendSplit, stopSplit } = useC2.getState();

  const draftScope = `${s.activeAccount || ""}::${s.id || "__split__"}`;
  const text = useDrafts((st) => draftBucketOf(draftScope)(st).text);
  const lost = useDrafts((st) => draftBucketOf(draftScope)(st).lost);
  const setText = (u: string | ((prev: string) => string)) => useDrafts.getState().setText(draftScope, u);
  useSendBackEarly(s.id, !!text.trim());

  const [pickOpen, setPickOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const pickBtn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [findStep, setFindStep] = useState<FindStep>();
  const ta = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const prev = useRef<{ first?: number; height: number }>({ height: 0 });
  /** 视口顶上那一行和它离顶边的距离。没在跟底部时，上面多出、少了或变高了东西，都把这一行放回原处 */
  const anchor = useRef<{ row: Element; top: number } | undefined>(undefined);
  const pin = useCallback(() => {
    const el = box.current,
      col = el?.firstElementChild;
    anchor.current = el && col instanceof HTMLElement ? pinRow(el, col) : undefined;
  }, []);
  const jumpToFind = useCallback(
    (row: Element, range?: Range) => {
      const el = box.current;
      if (!el) return;
      follow.current = false;
      centerFindHit(el, row, range);
      pin();
    },
    [pin],
  );
  const loadOlderPage = useCallback(
    (automatic = false) => {
      follow.current = false;
      pin();
      return loadOlderSplit(automatic);
    },
    [pin, loadOlderSplit],
  );
  const continueFind = useCallback(() => loadOlderPage(true), [loadOlderPage]);

  const session = s.sessions.find((c) => c.id === s.id);
  const running = !!session?.running;
  const escStop = useEscStop(running, s.id, stopSplit);

  useLayoutEffect(() => {
    follow.current = true;
    anchor.current = undefined;
    prev.current = { height: 0 };
  }, [s.id]);
  // 换对话宽度：字重新折行，和主区一样在换档时（还是旧排版）钉住屏幕最上面那一段，宽度变了以后放回原处。
  // 单独放：重排时浏览器自己调了滚动位置会先触发 onScroll，那里的 pin() 会把 anchor 换成整行
  const widthPin = useRef<{ row: Element; top: number } | null>(null);
  useEffect(
    () =>
      useUiPrefs.subscribe((st, p) => {
        const el = box.current,
          col = el?.firstElementChild;
        if (st.chatWidth === p.chatWidth || !el || !(col instanceof HTMLElement) || follow.current) return;
        widthPin.current = pinBlock(el, col) ?? null;
      }),
    [],
  );
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const first = s.items[0]?.id;
    if (follow.current) el.scrollTop = el.scrollHeight;
    // 往前加载了一页：保持视线不跳。锚行还在就按它摆，不在了（整列重建）再按总高度的差补
    else if (
      !(anchor.current && keepRow(el, anchor.current)) &&
      prev.current.first !== undefined &&
      first !== prev.current.first
    )
      el.scrollTop += el.scrollHeight - prev.current.height;
    prev.current = { first, height: el.scrollHeight };
    pin();
  }, [s.items]);
  // 不经过 items 的高度变化（步骤展开收起、图片载入、慢一拍才排好的内容）：没在跟底部就把锚行放回原处
  useEffect(() => {
    const el = box.current,
      col = el?.querySelector(".split-col");
    if (!el || !col) return;
    let colW = col.clientWidth;
    const ro = new ResizeObserver(() => {
      const widthChanged = col.clientWidth !== colW;
      colW = col.clientWidth;
      const pinW = widthChanged ? widthPin.current : null;
      if (widthChanged) widthPin.current = null;
      // 换档前没在跟底部才会有 pinW：变宽以后内容变矮，浏览器把滚动位置收到底，那次 onScroll 可能先到、把 follow 置成 true
      if (pinW && keepRow(el, pinW)) pin();
      else if (follow.current) el.scrollTop = el.scrollHeight;
      else if (anchor.current) keepRow(el, anchor.current);
      prev.current.height = el.scrollHeight;
    });
    ro.observe(col);
    return () => ro.disconnect();
  }, [s.id]);
  useGrowFallback(ta, text);
  const local = useLocalLinks();
  // 各行自己填本机图片；来了新内容时只把已经填过的再对一遍磁盘
  useEffect(() => {
    recheckLocalImages();
  }, [s.items]);

  if (!s.id) return null;

  const go = async () => {
    const rawText = text;
    const t = rawText.trim();
    if (!t || sending || s.conn !== "ready") return;
    const scope = draftScope;
    setSending(true);
    try {
      const ok = await sendSplit(t);
      if (ok) useDrafts.getState().clearSent(scope, { text: rawText });
    } finally {
      setSending(false);
    }
  };

  const onCodeClick = (e: React.MouseEvent) => {
    if (local.onClick(e)) return;
    const target = e.target as HTMLElement;
    if (target.closest(".code-wrap")) {
      codeWrap.set(!codeWrap.get());
      return;
    }
    const art = target.closest<HTMLElement>(".code-art");
    if (art) {
      void import("./ArtifactView").then((m) => m.previewCodeBlock(art, useC2.getState().splitSession));
      return;
    }
    const b = target.closest(".code-copy");
    if (!b) return;
    const code = b.closest(".code")?.querySelector("code")?.textContent || "";
    navigator.clipboard.writeText(code).then(() => {
      b.textContent = "已复制";
      setTimeout(() => {
        b.textContent = "复制";
      }, 1500);
    });
  };

  const choices = s.sessions.filter((c) => !c.archived).sort((a, b) => b.updated_at - a.updated_at);

  return (
    <section className="split-pane" aria-label="分屏对话窗格">
      <header className="split-head">
        <button
          ref={pickBtn}
          type="button"
          className={"split-title-btn" + (pickOpen ? " open" : "")}
          aria-haspopup="menu"
          aria-expanded={pickOpen}
          title="切换右侧分屏显示的对话"
          onClick={() => setPickOpen(!pickOpen)}
        >
          <span className="split-title">{listTitle(session?.title)}</span>
          {isOtherAgent(session) && <span className="meta agent-tag">{agentName(session!.agent!)}</span>}
          {running && <span className="run" aria-label="运行中" />}
          <ChevronDownIcon size={12} className="caret-svg" />
        </button>
        <Popover
          open={pickOpen}
          onClose={() => setPickOpen(false)}
          anchor={pickBtn}
          side="below-left"
          className="model-pop"
          label="选择分屏对话"
        >
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <div className="pop-label">切换分屏对话</div>
            {choices.slice(0, 16).map((c) => (
              <PopItem
                key={c.id}
                tick={c.id === s.id}
                desc={
                  [isOtherAgent(c) && agentName(c.agent!), c.folder && baseName(c.folder)]
                    .filter(Boolean)
                    .join(" · ") || undefined
                }
                onClick={() => {
                  setPickOpen(false);
                  openSplit(c.id);
                }}
              >
                {listTitle(c.title)}
              </PopItem>
            ))}
          </div>
        </Popover>
        {session?.folder && (
          <span className="meta folder-tag" title={session.folder}>
            <FolderIcon size={12} />
            <span>{baseName(session.folder)}</span>
          </span>
        )}
        <span className="grow" />
        {s.current && s.current !== s.id && (
          <button
            type="button"
            className="ghost icon"
            onClick={swapSplit}
            title="互换左右对话"
            aria-label="互换左右对话"
          >
            <SwapIcon size={14} />
          </button>
        )}
        <button
          type="button"
          className="ghost icon"
          onClick={closeSplit}
          title={keys("关闭分屏（Cmd+\\）")}
          aria-label="关闭分屏"
        >
          <CloseIcon />
        </button>
      </header>

      {findRequest && closeFind && (
        <ChatFind
          request={findRequest}
          items={s.items}
          box={box}
          leading={Number(s.hasMore) + Number(s.loading && !s.items.length) + (s.historyError ? 2 : 0)}
          hasMore={s.hasMore}
          loading={s.loading}
          loadOlder={loadOlderPage}
          continueOlder={continueFind}
          onClose={closeFind}
          onReveal={setFindStep}
          onJump={jumpToFind}
        />
      )}
      {local.overlay}
      <SelectionBar host={box} pick={answerPick} onQuote={quoteToSplit} />
      <div
        className={"split-chat" + (viewMode === "trace" ? " is-trace" : "")}
        ref={box}
        tabIndex={0}
        onClick={onCodeClick}
        onContextMenu={local.onContextMenu}
        onKeyDown={local.onKeyDown}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          prev.current.height = el.scrollHeight;
          pin();
        }}
      >
        <div className="col split-col">
          {s.hasMore && (
            <button type="button" className="more" disabled={s.loading} onClick={() => loadOlderPage()}>
              {s.loading ? "加载中…" : "加载更早的内容"}
            </button>
          )}
          {s.loading && !s.items.length && (
            <div className="chat-loading" role="status">
              正在加载对话…
            </div>
          )}
          {s.historyError && (
            <>
              <div className="chat-loading" role="status">
                {s.historyError}
              </div>
              <button type="button" className="more" onClick={() => reloadHistory(true)}>
                重新加载
              </button>
            </>
          )}
          {s.items.map((it) => {
            if (it.k === "user") {
              const sp = splitMessage(it.text);
              return (
                <div key={it.id} className="m user">
                  {sp.attachments.length > 0 && <SentAttachments list={sp.attachments} />}
                  {sp.uploads.length > 0 && <UploadTags list={sp.uploads} />}
                  {(sp.rest || !(sp.attachments.length || sp.uploads.length)) && (
                    <div className="bubble">{sp.rest}</div>
                  )}
                </div>
              );
            }
            if (it.k === "ai")
              return (
                <div key={it.id} className={"m ai" + (it.streaming ? " streaming" : "")}>
                  <AnswerBody text={it.text} streaming={it.streaming} />
                </div>
              );
            if (it.k === "steps")
              return (
                <Steps key={it.id} item={it} find={findRequest && findStep?.item.id === it.id ? findStep : undefined} />
              );
            if (it.k === "card") return <CardView key={it.id} item={it} />;
            if (it.k === "file") return <FileCard key={it.id} item={it} />;
            if (it.k === "resume") return <ResumeNote key={it.id} item={it} />;
            if (it.k === "guest") return <GuestCard key={it.id} item={it} session={s.id} />;
            return <NoteRow key={it.id} item={it} session={s.id} />;
          })}
          <LocalNote id={s.id} />
          {running && (
            <div className="working" role="status">
              <WaitDots />
              <Sweep className="wait-phrase" text="分屏对话运行中…" />
            </div>
          )}
        </div>
      </div>

      <div className="split-dock">
        <Outbox session={s.id} />
        <div className={"composer inline no-mascot" + (!text.trim() ? " draft-empty" : "")}>
          {!!lost && (
            <div className="cbar tipbar" role="status">
              <span>上次没发的草稿里有 {lost} 个附件没留下（图片和文件不存盘），要的话重新加一下。</span>
              <button type="button" className="p-btn" onClick={() => useDrafts.getState().dismissLost(draftScope)}>
                知道了
              </button>
            </div>
          )}
          <div className="input-box">
            <textarea
              ref={ta}
              rows={1}
              value={text}
              placeholder={s.conn === "ready" ? `发消息给「${listTitle(session?.title, "右侧对话")}」…` : "等待连接…"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  go();
                } else if (e.key === "Escape" && running) {
                  e.preventDefault();
                  if (!e.repeat) escStop.press();
                }
                if (e.key !== "Escape") escStop.disarm();
              }}
            />
            {escStop.armed && (
              <span className="stop-confirm" role="status">
                再按一次 Esc 停止
              </span>
            )}
            <div className="inline-actions">
              {running && (
                <button
                  type="button"
                  className="inline-stop"
                  onClick={() => {
                    escStop.disarm();
                    stopSplit();
                  }}
                  title="停止右侧对话（连按两次 Esc）"
                  aria-label="停止"
                />
              )}
              {(!running || !!text.trim()) && (
                <button
                  type="button"
                  className="inline-send"
                  disabled={!text.trim() || sending || s.conn !== "ready"}
                  onClick={go}
                  title="发送到右侧对话（Enter）"
                  aria-label="发送"
                >
                  <EnterIcon />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
