import { transport } from "../bridge";
import { navigatePreview, openPreview, selectPreview, tabsOf } from "../preview";
import { folderOf, useC2 } from "../store";
import { parsePortScan, portScan } from "./port-scan";
import { translateServerText } from "./server-text";
import { cloudProbe } from "./shell";

export interface ForwardedPort {
  local: number;
  remote: number;
  connections: number;
  error: string;
}

interface RememberedPort {
  account: string;
  remote: number;
  local: number;
}

const STORAGE_KEY = "c2-cloud-ports";

function remembered(): RememberedPort[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveRemembered(ports: RememberedPort[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ports));
}

function rememberPort(account: string, remote: number, local: number) {
  saveRemembered([
    ...remembered().filter((p) => p.account !== account || p.remote !== remote),
    { account, remote, local },
  ]);
}

export function forgetPort(account: string, remote: number) {
  saveRemembered(remembered().filter((p) => p.account !== account || p.remote !== remote));
}

export const cloudPreviewFolder = (account: string) => `cloud:${account}`;
export const portErrorText = (error: unknown) =>
  translateServerText(error instanceof Error ? error.message : String(error));
export const portAddress = (local: number) => `http://127.0.0.1:${local}/`;

export function portFromUrl(href: string): number | undefined {
  const match = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(?=[/?#]|$)/i.exec(href);
  if (match && URL.canParse(href)) return Number(match[1]);
}

export function forwardedUrl(local: number, target?: string) {
  if (!target) return portAddress(local);
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(local);
  return url.href;
}

/** 容器里在跑的网页服务的端口；没查成是 null */
export async function findCloudPorts(known: number[]): Promise<number[] | null> {
  const a = await cloudProbe(portScan(known));
  return a.error ? null : parsePortScan(a.out || "");
}

export async function forwardPreview(port: number, target?: string) {
  const {
    prefs: { active: account },
    status,
  } = useC2.getState();
  if (status !== "online") throw new Error("尚未连接服务器，连接后可转发云端端口。");
  const local = await transport.invoke<number>("port_forward", { port });
  const state = useC2.getState();
  if (state.prefs.active !== account) {
    // 等回复时切了账号：这个监听会把请求送进新账号的容器，关掉
    await transport.invoke("port_stop", { local }).catch(() => {});
    return false;
  }
  rememberPort(account, port, local);
  const id = openPreview(cloudPreviewFolder(account), forwardedUrl(local, target), { cloudPort: port });
  if (id) selectPreview(folderOf(state), id);
  return !!id;
}

/** 每次上线都恢复，此时内核可能经过 halt()，也可能只是自动重连。 */
export function watchCloudPortRestore() {
  let revision = 0;
  const restore = async (account: string, current: () => boolean) => {
    // 自动重连不经过 halt()，监听还在：那些不重开，预览也不重新加载
    const listening = new Map(
      ((await transport.invoke<ForwardedPort[]>("port_list").catch(() => null)) ?? []).map((r) => [r.remote, r.local]),
    );
    for (const saved of remembered().filter((p) => p.account === account)) {
      const { remote, local: previous } = saved;
      const stillWanted = () => current() && remembered().some((p) => p.account === account && p.remote === remote);
      if (!current()) return;
      if (!stillWanted()) continue;
      try {
        let local = listening.get(remote);
        if (local == null) {
          try {
            local = await transport.invoke<number>("port_forward", { port: remote, local: previous });
          } catch (error) {
            if (!stillWanted()) continue;
            if (!/port \d+ is not free on this computer/.test(String(error))) throw error;
            local = await transport.invoke<number>("port_forward", { port: remote });
          }
          if (useC2.getState().prefs.active !== account) {
            await transport.invoke("port_stop", { local }).catch(() => {});
            return;
          }
        }
        if (!stillWanted() || local === previous) continue;
        rememberPort(account, remote, local);
        for (const tab of tabsOf(cloudPreviewFolder(account))) {
          if (tab.cloudPort === remote) navigatePreview(tab.id, forwardedUrl(local, tab.url));
        }
      } catch (error) {
        if (stillWanted()) useC2.setState({ error: portErrorText(error) });
      }
    }
  };
  const update = (state: ReturnType<typeof useC2.getState>, last?: ReturnType<typeof useC2.getState>) => {
    const {
      status,
      prefs: { active },
    } = state;
    if (status === last?.status && active === last.prefs.active) return;
    const run = ++revision;
    if (active && status === "online") void restore(active, () => revision === run);
  };
  const unsubscribe = useC2.subscribe(update);
  update(useC2.getState());
  return () => {
    revision++;
    unsubscribe();
  };
}
