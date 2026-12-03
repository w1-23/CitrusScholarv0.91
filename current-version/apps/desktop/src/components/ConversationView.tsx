import { useLocale } from "../lib/locale.js";
import './turn-files.css';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Citation, LibraryFile } from '../lib/types.js';
import type { Round } from '../lib/conversation-state.js';
import { api } from "../lib/bridge.js";
import { Markdown } from './Markdown.js';
import { ResearchProcess } from './ResearchProcess.js';
import { CitationList } from './CitationChip.js';
import { ArtifactFiles, AttachmentCards } from './ArtifactFiles.js';
import { TurnNavigation } from './workspace-shell/index.js';

const RoundView = memo(function RoundView({ round, onCitation, onReference, onPreview, onMark }: {onMark?: (file: LibraryFile, delivery: boolean) => Promise<unknown>; round: Round; onCitation: (c: Citation) => void; onReference: (f: LibraryFile) => void; onPreview: (f: LibraryFile) => void}) {
  const {t} = useLocale();
  const used = new Set(round.blocks.flatMap(block => block.kind === 'answer' ? Array.from(block.text.matchAll(/\[(\d+)\]/g), match => Number(match[1])) : []));
  const citations = round.citations.filter(item => item.n !== undefined && used.has(item.n));
  const answer = round.blocks.flatMap(block => block.kind === 'answer' ? [block.text] : []).join('\n');
  return <article className="conversation-round" data-round={round.id}>
    <div className="user-turn"><AttachmentCards files={round.attachments} compact onPreview={onPreview} /><div className="user-line"><p>{round.text}</p></div></div>
    {round.blocks.map((block, index) => block.kind === 'answer'
      ? <Markdown key={block.id} text={block.text} onCite={n => { const match = citations.find(item => item.n === n); if (match) onCitation(match); }} />
      : <ResearchProcess key={block.id} items={block.items} providerReasoning={block.reasoning} state={round.state === 'running' && index < round.blocks.length - 1 ? 'completed' : round.state} />)}
    {round.state === 'running' && round.blocks.length === 0 && <ResearchProcess items={[]} state="running" />}
    {round.error && <p className="error" role="alert">{round.error}</p>}
    <ArtifactFiles files={round.files} onReference={onReference} onPreview={onPreview} onMark={onMark} />
    <CitationList citations={citations} onOpen={onCitation} />
    {!!round.sources.length && <details className="web-sources"><summary>{t(`公网来源 · ${round.sources.length} 条`, `Web sources · ${round.sources.length}`)}</summary><ul>{round.sources.map(source => <li key={source.ref}><button type="button" className="btn ghost" onClick={() => void api.citation.openExternal(source.url).catch(() => undefined)}>{source.title}</button>{answer.includes(`[${source.ref}]`) && <small>{t('已引用','Cited')}</small>}</li>)}</ul></details>}
  </article>;
});

export interface ScrollPosition { top: number; following: boolean }

function visibleRound(node: HTMLDivElement) {
  const top = node.getBoundingClientRect().top;
  const rounds = Array.from(node.querySelectorAll<HTMLElement>('.conversation-round'));
  return (rounds.find(row => row.getBoundingClientRect().bottom >= top + 40) ?? rounds.at(-1))?.dataset.round ?? null;
}

export function ConversationView({ rounds, onCitation, onReference, onPreview, position, savePosition, children, onMark, jump }: {
  onMark?: (file: LibraryFile, delivery: boolean) => Promise<unknown>; jump?: {id: string; revision: number};
  rounds: Round[]; onCitation: (citation: Citation) => void; onReference: (file: LibraryFile) => void; onPreview: (file: LibraryFile) => void; position?: ScrollPosition; savePosition: (value: ScrollPosition) => void; children: ReactNode;
}) {
  const {t} = useLocale();
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(position?.following ?? true);
  const restored = useRef(false);
  // A jump near the bottom should not re-enable streaming follow on its own scroll event.
  const jumpTop = useRef<number | null>(null);
  const [atBottom, setAtBottom] = useState(position?.following ?? true);
  const [active, setActive] = useState<string | null>(null);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node || !rounds.length) return;
    if (!restored.current && position && !following.current) {
      node.scrollTop = position.top;
      setActive(visibleRound(node));
    }
    restored.current = true;
    if (following.current) node.scrollTop = node.scrollHeight;
  }, [rounds]);
  function onScroll() {
    const node = scroll.current;
    if (!node) return;
    if (jumpTop.current !== null && Math.abs(jumpTop.current - node.scrollTop) < 1) return;
    jumpTop.current = null;
    const near = node.scrollHeight - node.clientHeight - node.scrollTop < 42;
    following.current = near;
    savePosition({ top: node.scrollTop, following: near });
    setAtBottom(near);
    setActive(near ? null : visibleRound(node));
  }
  function selectTurn(id: string) {
    const node = scroll.current;
    const row = node?.querySelector<HTMLElement>(`.conversation-round[data-round="${CSS.escape(id)}"]`);
    if (!node || !row) return;
    following.current = false;
    node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - 18;
    jumpTop.current = node.scrollTop;
    setActive(id);
    setAtBottom(false);
    savePosition({ top: node.scrollTop, following: false });
  }
  useLayoutEffect(() => { if (jump) selectTurn(jump.id); }, [jump]);
  function returnToLatest() {
    const node = scroll.current;
    if (!node) return;
    jumpTop.current = null;
    following.current = true;
    node.scrollTop = node.scrollHeight;
    setActive(null);
    setAtBottom(true);
    savePosition({ top: node.scrollTop, following: true });
  }
  return <div className="conversation-view">
    <div className="conversation-turn-frame">
      <TurnNavigation turns={rounds} activeTurnId={atBottom ? rounds.at(-1)?.id ?? null : active}
        showReturnToLatest={rounds.length > 0 && !atBottom} onSelectTurn={selectTurn} onReturnToLatest={returnToLatest} />
      <div className="conversation-content" ref={scroll} onScroll={onScroll}>
        <div className="conversation-column">
          {rounds.length === 0 && <div className="conversation-placeholder"><h2>{t("今天研究点什么？","What are you researching today?")}</h2><p>{t("输入问题，或添加本地资料开始。","Ask a question or add a local file to get started.")}</p></div>}
          {rounds.map(round => <RoundView key={round.id} round={round} onMark={onMark} onCitation={onCitation} onReference={onReference} onPreview={onPreview} />)}
        </div>
      </div>
    </div>
    {children}
  </div>;
}
