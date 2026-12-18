import { create } from "zustand";
import { json } from "./cloud/steps";
import type { C2State } from "./store/types";
import type { Item } from "./timeline";

type Card = Extract<Item, { k: "card" }>;
type PendingCards = Record<string, Card>;
export const useInboxCards = create(() => ({ pendingCards: {} as PendingCards }));

export function inboxCardId(session: string) {
  const id = useInboxCards.getState().pendingCards[session]?.data.id;
  return id == null ? undefined : String(id);
}

export function retainPendingCards(
  cards: PendingCards,
  waiting: C2State["awaitingSessions"],
  current: string | null,
  split: string | null,
) {
  const ids = Object.keys(cards).filter((id) => !waiting[id] || id === current || id === split);
  if (!ids.length) return cards;
  const next = { ...cards };
  for (const id of ids) delete next[id];
  return next;
}

let cardSeq = 0;
export function noteInboxCard(session: string, kind: Card["kind"], text: string) {
  const data = json(text);
  const prev = useInboxCards.getState().pendingCards;
  if (data.id == null && !(session in prev)) return;
  const pendingCards = { ...prev };
  if (data.id == null) delete pendingCards[session];
  else pendingCards[session] = { k: "card", id: ++cardSeq, kind, session, data };
  useInboxCards.setState({ pendingCards });
}
