import { useState } from "react";
import { useLocale } from "../../lib/locale.js";
import { IconDoc } from "../Icons.js";
import { Chevron } from "./ShellIcons.js";

export type HistoryGroup = {
  id: string;
  label: string;
  items: ReadonlyArray<{ id: string; title: string; status?: string }>;
};

type Props = {
  groups: readonly HistoryGroup[];
  activeSessionId: string | null;
  onSelect: (id: string) => void;
};

export function SessionHistory({ groups, activeSessionId, onSelect }: Props) {
  const { t } = useLocale();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const populated = groups.filter((group) => group.items.length > 0);
  if (!populated.length) return <p className="csws-history-empty">{t("还没有会话，点击新建开始。", "No conversations yet. Start a new one to begin.")}</p>;

  return (
    <nav className="csws-history" aria-label={t("会话历史", "Conversation history")}>
      {populated.map((group) => {
        const expanded = !collapsed.has(group.id);
        return (
          <section key={group.id} className="csws-history-group">
            <h3>
              <button type="button" aria-expanded={expanded} onClick={() => setCollapsed((previous) => {
                const next = new Set(previous);
                if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
                return next;
              })}>
                <Chevron /> <span>{group.label}</span><span className="csws-history-count">{group.items.length}</span>
              </button>
            </h3>
            {expanded && <ul>
              {group.items.map((item) => (
                <li key={item.id}>
                  <button type="button" className="csws-history-item" aria-current={item.id === activeSessionId ? "page" : undefined} title={item.title} onClick={() => onSelect(item.id)}>
                    <IconDoc size={15} />
                    <span><strong>{item.title || t("未命名会话", "Untitled conversation")}</strong>{item.status && <small>{item.status}</small>}</span>
                  </button>
                </li>
              ))}
            </ul>}
          </section>
        );
      })}
    </nav>
  );
}
