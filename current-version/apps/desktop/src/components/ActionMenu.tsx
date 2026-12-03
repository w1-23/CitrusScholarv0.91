import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./action-menu.css";

type Placement = "top" | "bottom";

type MenuItem = {
  id: string;
  label: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
};

type ActionMenuProps = {
  label: string;
  trigger: ReactNode;
  items: readonly MenuItem[];
  className?: string;
  triggerClassName?: string;
  align?: "start" | "end";
  placement?: Placement;
};

export function ActionMenu({ label, trigger, items, className, triggerClassName, align = "end", placement = "bottom" }: ActionMenuProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const initialFocus = useRef<"first" | "last" | "checked">("first");
  const options = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);

  useLayoutEffect(() => {
    const trigger = triggerRef.current, menu = menuRef.current;
    if (!open || !trigger || !menu) return;
    menu.showPopover(); // Top layer avoids clipping and preserves the trigger's DOM/keyboard scope.
    const edge = 8, gap = 5;
    let frame = 0;
    const place = () => {
      frame = 0;
      const rect = trigger.getBoundingClientRect();
      const viewport = document.documentElement;
      const w = viewport.clientWidth, h = viewport.clientHeight;
      if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > h || rect.right < 0 || rect.left > w) {
        setOpen(false);
        return;
      }
      menu.style.minWidth = `${Math.min(rect.width, Math.max(0, w - edge * 2))}px`;
      const menuWidth = menu.getBoundingClientRect().width;
      const desiredHeight = Math.min(320, menu.scrollHeight + 2);
      const above = Math.max(0, rect.top - gap - edge);
      const below = Math.max(0, h - rect.bottom - gap - edge);
      const top = placement === 'top' ? above >= desiredHeight || above >= below : below < desiredHeight && above > below;
      menu.style.maxHeight = `${Math.max(0, Math.min(desiredHeight, top ? above : below))}px`;
      const left = align === 'start' ? rect.left : rect.right - menuWidth;
      menu.style.left = `${Math.max(edge, Math.min(left, w - edge - menuWidth))}px`;
      menu.style.top = `${top ? rect.top - gap - menu.getBoundingClientRect().height : rect.bottom + gap}px`;
    };
    const schedule = (event?: Event) => {
      if (event?.target instanceof Node && menu.contains(event.target)) return;
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    const menuButtons = options();
    const focus = initialFocus.current === "last" ? menuButtons.at(-1) : initialFocus.current === "checked" ? (menuButtons.find((button) => button.getAttribute("aria-checked") === "true") ?? menuButtons[0]) : menuButtons[0];
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const dismiss = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !hostRef.current?.contains(event.target)) setOpen(false);
    };
    const anchor = new IntersectionObserver(([entry]) => { if (!entry?.isIntersecting) setOpen(false); });
    anchor.observe(trigger);
    const resize = new ResizeObserver(() => schedule());
    resize.observe(trigger);
    resize.observe(menu);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      anchor.disconnect();
      resize.disconnect();
      if (menu.matches(':popover-open')) menu.hidePopover();
    };
  }, [open, align, placement]);

  function show(focus: typeof initialFocus.current) {
    initialFocus.current = focus;
    setOpen(true);
  }

  function close() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!open) return;
    const buttons = options();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let target: HTMLButtonElement | undefined;
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      // Transfer from the trigger's native tab order, including Shift+Tab.
      close();
      return;
    } else if (event.key === "Home") target = buttons[0];
    else if (event.key === "End") target = buttons.at(-1);
    else if (event.key === "ArrowDown") target = buttons[(index + 1) % buttons.length];
    else if (event.key === "ArrowUp") target = buttons[(index < 0 ? buttons.length - 1 : index + buttons.length - 1) % buttons.length];
    else if (event.key.length === 1 && event.key !== " " && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const key = event.key.toLocaleLowerCase();
      target = [...buttons.slice(index + 1), ...buttons.slice(0, index + 1)].find((button) => button.textContent?.trim().toLocaleLowerCase().startsWith(key));
      if (!target) return;
    } else return;
    event.preventDefault();
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  return (
    <div className={`cs-action-menu${className ? ` ${className}` : ""}`} data-align={align} data-placement={placement} ref={hostRef} onKeyDown={navigate}>
      <button ref={triggerRef} type="button" className={`cs-action-trigger${triggerClassName ? ` ${triggerClassName}` : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={!items.length}
        onClick={() => open ? close() : show("checked")}
        onKeyDown={(event) => {
          if (open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          show(event.key === "ArrowUp" ? "last" : "first");
        }}>{trigger}</button>
      {open && <div id={id} role="menu" popover="manual" aria-label={label} className="cs-action-popover" ref={menuRef}>
        {items.map((item) => <button key={item.id} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} tabIndex={-1}
          aria-checked={item.checked} aria-disabled={item.disabled || undefined} data-danger={item.danger || undefined}
          onClick={() => { if (!item.disabled) { close(); item.onSelect(); } }}>
          <span>{item.label}</span>{item.checked && <span aria-hidden="true">✓</span>}
        </button>)}
      </div>}
    </div>
  );
}

export function ChoiceMenu<T extends string>({ options, label, value, onChange, className, triggerClassName, placement = "top" }: {
  options: readonly { value: T; label: string }[];
  label: string;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  triggerClassName?: string;
  placement?: Placement;
}) {
  const selected = options.find((option) => option.value === value);
  return <ActionMenu label={label} className={className} triggerClassName={triggerClassName} placement={placement} align="start"
    trigger={<>{selected?.label ?? label}<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" /></svg></>}
    items={options.map((option) => ({ id: option.value, label: option.label, checked: option.value === value, onSelect: () => onChange(option.value) }))} />;
}
