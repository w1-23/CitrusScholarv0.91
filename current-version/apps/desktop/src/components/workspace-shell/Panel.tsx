import { useLocale } from "../../lib/locale.js";
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { IconCross } from "../Icons.js";

export type PanelKind = "history" | "library" | "context";

const widths: Record<PanelKind, { initial: number; min: number; max: number }> = {
  history: { initial: 286, min: 194, max: 460 },
  library: { initial: 460, min: 260, max: 760 },
  context: { initial: 448, min: 260, max: 760 },
};

type PanelProps = {
  id: string;
  kind: PanelKind;
  title: string;
  heading?: ReactNode;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  controls?: ReactNode;
};

export function Panel({ id, kind, title, heading, open, onClose, children, controls }: PanelProps) {
  const {t} = useLocale();
  const { initial, min, max } = widths[kind];
  const [width, setWidth] = useState(initial);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const direction = kind === "history" ? 1 : -1;
  const setBounded = (size: number) => setWidth(Math.max(min, Math.min(max, Math.round(size))));
  const measured = () => panel.current?.getBoundingClientRect().width || width;

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, width: measured() };
    setDragging(true);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (state?.pointer !== event.pointerId) return;
    setBounded(state.width + (event.clientX - state.x) * direction);
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 40 : 12;
    if (event.key === "Home") setBounded(min);
    else if (event.key === "End") setBounded(max);
    else if (event.key === "ArrowLeft") setBounded(measured() - step * direction);
    else if (event.key === "ArrowRight") setBounded(measured() + step * direction);
    else return;
    event.preventDefault();
  }

  return (
    <aside id={id} ref={panel} className={`csws-panel csws-panel--${kind}`} style={{ width }} aria-labelledby={heading == null ? titleId : undefined} aria-label={heading != null ? title : undefined} hidden={!open}>
      <div
        className="csws-resizer"
        data-dragging={dragging || undefined}
        role="separator"
        tabIndex={0}
        aria-label={t(`调整${title}宽度`,`Resize ${title}`)}
        aria-controls={id}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onKeyDown={key}
        onDoubleClick={() => setWidth(initial)}
      />
      <header className="csws-panel-head">
        {heading ?? <h2 id={titleId}>{title}</h2>}
        {controls}
        <button type="button" className="csws-icon-button csws-icon-button--small" title={t(`关闭${title}`,`Close ${title}`)} aria-label={t(`关闭${title}`,`Close ${title}`)} onClick={onClose}>
          <IconCross size={17} />
        </button>
      </header>
      <div className="csws-panel-body">{children}</div>
    </aside>
  );
}
