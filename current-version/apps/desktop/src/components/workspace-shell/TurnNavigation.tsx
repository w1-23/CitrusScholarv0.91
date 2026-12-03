import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLocale } from "../../lib/locale.js";
import { ArrowDown, ArrowUp } from "./ShellIcons.js";

export type NavigationTurn = { id: string; text: string; pending?: boolean };

export type TurnNavigationProps = {
  turns: readonly NavigationTurn[];
  activeTurnId: string | null;
  onSelectTurn: (id: string) => void;
  showReturnToLatest: boolean;
  onReturnToLatest: () => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
};

const question = (value: string, empty: string) => {
  const cleaned = value.replace(/\\[nrt]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > 146 ? `${cleaned.slice(0, 145)}…` : cleaned || empty;
};

export function TurnNavigation({ turns, activeTurnId, onSelectTurn, showReturnToLatest, onReturnToLatest, hasMore, onLoadMore, loadingMore }: TurnNavigationProps) {
  const { t } = useLocale();
  const empty = t("（空提问）", "(No question text)");
  const more = t("继续加载更早的提问", "Load earlier questions");
  const latest = t("返回最新", "Back to latest");
  const track = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<{ id: string; top: number } | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const previewIndex = preview ? turns.findIndex((turn) => turn.id === preview.id) : -1;

  useEffect(() => {
    const list = track.current;
    const tick = active.current;
    if (!list || !tick || list.contains(document.activeElement)) return;
    const viewport = list.getBoundingClientRect();
    const target = tick.getBoundingClientRect();
    if (target.top < viewport.top) list.scrollTop += target.top - viewport.top;
    if (target.bottom > viewport.bottom) list.scrollTop += target.bottom - viewport.bottom;
  }, [activeTurnId, turns.length]);

  function showPreview(tick: HTMLButtonElement, id: string) {
    const region = nav.current?.getBoundingClientRect();
    if (!region) return;
    const target = tick.getBoundingClientRect();
    setPreview({ id, top: Math.max(26, Math.min(region.height - 26, (target.top + target.bottom) / 2 - region.top)) });
  }

  function clearHover(list: HTMLDivElement) {
    setHovered(null);
    const focused = document.activeElement;
    if (focused instanceof HTMLButtonElement && focused.dataset.turnId && list.contains(focused) && focused.matches(':focus-visible')) {
      const viewport = list.getBoundingClientRect();
      const bounds = focused.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
        showPreview(focused, focused.dataset.turnId);
        return;
      }
    }
    setPreview(null);
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".csws-turn-tick"));
    const index = options.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : -1;
    if (to < 0 || to >= options.length) return;
    event.preventDefault();
    options[to].focus();
  }

  if (!turns.length && !hasMore && !showReturnToLatest) return null;
  return (
    <nav className="csws-turn-nav" aria-label={t("本会话提问定位", "Jump to a question in this conversation")} ref={nav}>
      <div className="csws-turn-track" data-density={turns.length > 40 ? "dense" : turns.length > 12 ? "medium" : "loose"} ref={track}
        onKeyDown={moveFocus} onScroll={(event) => clearHover(event.currentTarget)} onPointerLeave={(event) => clearHover(event.currentTarget)}>
        {hasMore && onLoadMore && <button type="button" className="csws-turn-earlier" title={more} aria-label={more} disabled={loadingMore} onClick={onLoadMore}><ArrowUp /></button>}
        {turns.map((turn, index) => {
          const distance = hovered === null ? 3 : Math.abs(index - hovered);
          const selected = turn.id === activeTurnId;
          const text = question(turn.text, empty);
          const label = turn.pending ? t(`第 ${index + 1} 次提问（正在保存） · ${text}`, `Question ${index + 1} (saving) · ${text}`) : t(`定位到第 ${index + 1} 次提问 · ${text}`, `Jump to question ${index + 1} · ${text}`);
          return <button type="button" className="csws-turn-tick" key={turn.id} ref={selected ? active : undefined}
            aria-current={selected ? "location" : undefined} aria-disabled={turn.pending || undefined} aria-label={label}
            data-turn-id={turn.id} data-pending={turn.pending || undefined} data-hover-distance={distance < 3 ? distance : undefined}
            onPointerEnter={(event) => { if (event.pointerType !== "touch") { setHovered(index); showPreview(event.currentTarget, turn.id); } }}
            onFocus={(event) => showPreview(event.currentTarget, turn.id)} onBlur={() => setPreview(null)}
            onClick={() => { if (!turn.pending) onSelectTurn(turn.id); }} />;
        })}
      </div>
      {preview && previewIndex >= 0 && <span className="csws-turn-preview" aria-hidden="true" style={{ top: preview.top }}>
        <strong>{t(`第 ${previewIndex + 1} 次提问`, `Question ${previewIndex + 1}`)}{turns[previewIndex].pending && t(" · 正在保存", " · Saving")}</strong>
        <span>{question(turns[previewIndex].text, empty)}</span>
      </span>}
      {showReturnToLatest && <button type="button" className="csws-turn-latest" title={latest} aria-label={latest} onClick={onReturnToLatest}><ArrowDown /></button>}
    </nav>
  );
}
