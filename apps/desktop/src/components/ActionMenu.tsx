import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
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

  useEffect(() => {
    if (!open) return;
    const menuButtons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const focus = initialFocus.current === "last" ? menuButtons.at(-1) : initialFocus.current === "checked" ? (menuButtons.find((button) => button.getAttribute("aria-checked") === "true") ?? menuButtons[0]) : menuButtons[0];
    focus?.focus();
    function dismiss(event: PointerEvent | FocusEvent) {
      if (event.target instanceof Node && !hostRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  function show(focus: typeof initialFocus.current) {
    initialFocus.current = focus;
    setOpen(true);
  }

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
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
    target?.focus();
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
      {open && <div id={id} role="menu" aria-label={label} className="cs-action-popover" ref={menuRef}>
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
