import { useLocale } from "../../lib/locale.js";
import { useEffect, useId, useRef, useState } from "react";
import { IconGear } from "../Icons.js";

export type ShellAccount = {
  name: string;
  avatarUrl?: string;
  detail?: string;
  actions?: ReadonlyArray<{ id: string; label: string; onSelect: () => void; danger?: boolean }>;
};

export function AccountMenu({ account }: { account: ShellAccount }) {
  const {t} = useLocale();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string>();
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent | FocusEvent) {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  return (
    <div ref={host} className="csws-account" onKeyDown={(event) => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }}>
      <button type="button" ref={trigger} className="csws-icon-button csws-account-trigger" aria-controls={id} aria-expanded={open} aria-label={t("账户与设置","Account and settings")} title={t("账户与设置","Account and settings")} onClick={() => setOpen(!open)}>
        {account.avatarUrl && account.avatarUrl !== failedAvatarUrl
          ? <img className="csws-avatar" src={account.avatarUrl} alt="" onError={() => setFailedAvatarUrl(account.avatarUrl)} />
          : <span className="csws-avatar" aria-hidden="true">{Array.from(account.name.trim())[0]?.toUpperCase() || <IconGear />}</span>}
      </button>
      <section id={id} className="csws-account-popover" aria-label={t("账户与设置","Account and settings")} hidden={!open}>
        <div className="csws-account-profile"><strong>{account.name || t("本地账户","Local account")}</strong>{account.detail && <small>{account.detail}</small>}</div>
        {!!account.actions?.length && <ul>{account.actions.map((action) => (
          <li key={action.id}><button type="button" data-danger={action.danger || undefined} onClick={() => {
            setOpen(false);
            trigger.current?.focus();
            action.onSelect();
          }}>{action.label}</button></li>
        ))}</ul>}
      </section>
    </div>
  );
}
