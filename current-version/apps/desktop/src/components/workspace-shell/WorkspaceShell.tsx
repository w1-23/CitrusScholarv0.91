import { useLocale } from "../../lib/locale.js";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { IconBook, IconPlus } from "../Icons.js";
import { AccountMenu, type ShellAccount } from "./AccountMenu.js";
import { Panel } from "./Panel.js";
import { SessionHistory, type HistoryGroup } from "./SessionHistory.js";
import { ContextIcon, HistoryIcon } from "./ShellIcons.js";

export type WorkspaceShellProps = {
  historyGroups: readonly HistoryGroup[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  account: ShellAccount;
  library?: ReactNode;
  context?: ReactNode;
  header?: ReactNode;
  contextInComposer?: boolean;
  brand?: ReactNode;
  turnNavigation?: ReactNode;
  children: ReactNode;
  railActions?: ReadonlyArray<{ id: string; label: string; icon: ReactNode; onSelect: () => void; active?: boolean }>;
  historyOpen?: boolean;
  libraryOpen?: boolean;
  contextOpen?: boolean;
  defaultHistoryOpen?: boolean;
  defaultLibraryOpen?: boolean;
  defaultContextOpen?: boolean;
  onHistoryOpenChange?: (open: boolean) => void;
  onLibraryOpenChange?: (open: boolean) => void;
  onContextOpenChange?: (open: boolean) => void;
};

function RailButton({ label, children, onClick, target, expanded, active, buttonRef }: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  target?: string;
  expanded?: boolean;
  active?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button ref={buttonRef} type="button" className="csws-icon-button" title={label} aria-label={label} aria-controls={target} aria-expanded={expanded} aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  );
}

function usePanelOpen(controlled: boolean | undefined, initial: boolean | (() => boolean), onChange?: (open: boolean) => void) {
  const [local, setLocal] = useState(initial);
  return [controlled ?? local, (open: boolean) => {
    if (controlled === undefined) setLocal(open);
    onChange?.(open);
  }] as const;
}

export function WorkspaceShell(props: WorkspaceShellProps) {
  const {t} = useLocale();
  const id = useId();
  const [historyOpen, setHistory] = usePanelOpen(props.historyOpen, () => props.defaultHistoryOpen ?? (
    typeof window === "undefined" || !window.matchMedia("(max-width: 690px)").matches
  ), props.onHistoryOpenChange);
  const [libraryOpen, setLibrary] = usePanelOpen(props.libraryOpen, props.defaultLibraryOpen ?? false, props.onLibraryOpenChange);
  const [contextOpen, setContext] = usePanelOpen(props.contextOpen, props.defaultContextOpen ?? false, props.onContextOpenChange);
  const historyButton = useRef<HTMLButtonElement>(null);
  const libraryButton = useRef<HTMLButtonElement>(null);
  const contextButton = useRef<HTMLButtonElement>(null);
  const hasLibrary = props.library != null;
  const hasContext = props.context != null;

  return (
    <div className="csws-shell" data-history={historyOpen} data-library={hasLibrary && libraryOpen} data-context={hasContext && contextOpen}>
      <nav className="csws-rail" aria-label={t("主导航","Main navigation")}>
        <RailButton label={historyOpen ? t("隐藏会话历史","Hide conversation history") : t("显示会话历史","Show conversation history")} target={`${id}-history`} expanded={historyOpen} buttonRef={historyButton} onClick={() => setHistory(!historyOpen)}><HistoryIcon /></RailButton>
        <div className="csws-rail-rule" />
        {!historyOpen && <RailButton label={t("新会话","New conversation")} onClick={props.onNewSession}><IconPlus size={21} /></RailButton>}
        {hasLibrary && <RailButton label={t("资料库","Library")} target={`${id}-library`} expanded={libraryOpen} buttonRef={libraryButton} onClick={() => setLibrary(!libraryOpen)}><IconBook size={19} /></RailButton>}
        {hasContext && !props.contextInComposer && <RailButton label={t("上下文概览","Context overview")} target={`${id}-context`} expanded={contextOpen} buttonRef={contextButton} onClick={() => setContext(!contextOpen)}><ContextIcon /></RailButton>}
        {props.railActions?.map((action) => <RailButton key={action.id} label={action.label} active={action.active} onClick={action.onSelect}>{action.icon}</RailButton>)}
        <div className="csws-rail-spacer" />
        <AccountMenu account={props.account} />
      </nav>

      <Panel id={`${id}-history`} kind="history" title={t("会话历史","Conversation history")} heading={props.brand} open={historyOpen} onClose={() => { setHistory(false); historyButton.current?.focus(); }}>
        <div className="csws-history-tools"><button type="button" className="csws-new-session" onClick={props.onNewSession}><IconPlus size={17} />{t("新会话","New conversation")}</button></div>
        <h2 className="csws-history-label">{t("会话历史","Conversation history")}</h2>
        <SessionHistory groups={props.historyGroups} activeSessionId={props.activeSessionId} onSelect={props.onSelectSession} />
      </Panel>

      <main className="csws-workspace">
        {props.header}
        <div className="csws-work-body">
          <div className="csws-work-content">{props.children}</div>
          {props.turnNavigation}
        </div>
      </main>

      {(hasLibrary || hasContext) && <div className="csws-drawers" hidden={!(hasLibrary && libraryOpen) && !(hasContext && contextOpen)}>
        {hasLibrary && <Panel id={`${id}-library`} kind="library" title={t("资料库","Library")} open={libraryOpen} onClose={() => { setLibrary(false); libraryButton.current?.focus(); }}>{props.library}</Panel>}
        {hasContext && <Panel id={`${id}-context`} kind="context" title={t("上下文概览","Context overview")} open={contextOpen} onClose={() => { setContext(false); (contextButton.current ?? document.querySelector<HTMLButtonElement>('.csws-status .context-button'))?.focus(); }}>{props.context}</Panel>}
      </div>}
    </div>
  );
}
