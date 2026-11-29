import { useEffect, useRef, useState } from "react";
import type { ChatMessage, Citation } from "../lib/types.js";
import { Markdown } from "./Markdown.js";
import { CitationList } from "./CitationChip.js";
import { SCENARIOS } from "../lib/scenarios.js";
import { IconCheck, IconCross, IconSpinner } from "./Icons.js";

const SUGGESTIONS = [
  "总结柑橘溃疡病抗性机制的最新证据，并给出引用",
  "检索我知识库中关于黄龙病检测的方法，列出章节来源",
  "用 OpenAlex 找 2023 年后柑橘抗旱的综述",
  "检查这份实验数据是否存在缺失值与重复样本",
];

export function Chat(props: {
  messages: ChatMessage[];
  streaming: boolean;
  tierLabel: string;
  onSend: (text: string) => void;
  onStop: () => void;
  onOpenCitation: (citation: Citation) => void;
  guides: Array<{ name: string; text: string }>;
}) {
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [props.messages]);

  function send() {
    const text = draft.trim();
    if (!text || props.streaming) return;
    setDraft("");
    props.onSend(text);
  }

  return (
    <>
      <div className="chat-scroll">
        <div className="chat-column">
          {!props.messages.length && (
            <div className="empty" style={{ minHeight: 420 }}>
              <h3>今天研究点什么？</h3>
              <div>知识库、文献与网络检索都由服务器统一提供，答案只引用真实来源。</div>
              <div className="suggestions">
                {SUGGESTIONS.map((item) => (
                  <button key={item} onClick={() => props.onSend(item)}>
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}
          {props.messages.map((message) =>
            message.role === "user" ? (
              <div className="msg user" key={message.id}>
                <div className="bubble">{message.text}</div>
              </div>
            ) : (
              <div className="msg assistant" key={message.id}>
                {!!message.tools.length && (
                  <div className="tools">
                    {message.tools.map((tool, index) => (
                      <div className={`tool-chip ${tool.status}`} key={`${tool.name}-${index}`}>
                        <span className="spinner">{tool.status === "running" ? <IconSpinner /> : tool.status === "failed" ? <IconCross /> : <IconCheck />}</span>
                        {labelOf(tool.name)}
                      </div>
                    ))}
                  </div>
                )}
                {message.text ? (
                  <Markdown text={message.text} onCite={(index) => {
                    const citation = message.citations.find((item) => item.n === index);
                    if (citation) props.onOpenCitation(citation);
                  }} />
                ) : (
                  message.streaming && <div className="hint" style={{ textAlign: "left" }}>思考中…</div>
                )}
                {message.error && <div className="error">{message.error}</div>}
                <CitationList citations={message.citations} onOpen={props.onOpenCitation} />
              </div>
            ),
          )}
          <div ref={bottom} />
        </div>
      </div>
      <div className="composer-wrap">
        <div className="scene-row">
          <span className="scene-label">科研场景</span>
          {SCENARIOS.map((scene) => (
            <button key={scene.id} className="scene-chip" title={scene.hint} onClick={() => setDraft(scene.prompt)}>
              {scene.title}
            </button>
          ))}
          {props.guides.length > 0 && (
            <select
              className="scene-guide"
              value=""
              onChange={(event) => {
                const guide = props.guides.find((item) => item.name === event.target.value);
                if (guide) setDraft((current) => `${current}

【会话指南】
${guide.text.slice(0, 4000)}`.trim());
              }}
            >
              <option value="">插入会话指南…</option>
              {props.guides.map((guide) => (
                <option key={guide.name} value={guide.name}>{guide.name}</option>
              ))}
            </select>
          )}
        </div>
        <div className="composer">
          <textarea
            rows={2}
            value={draft}
            placeholder={`向 ${props.tierLabel} 提问，Enter 发送，Shift+Enter 换行`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          {props.streaming ? (
            <button className="stop" onClick={props.onStop}>
              停止
            </button>
          ) : (
            <button onClick={send} disabled={!draft.trim()}>
              发送
            </button>
          )}
        </div>
        <div className="hint">回答基于真实检索结果；引用胶囊可回看原文并高亮对应段落。</div>
      </div>
    </>
  );
}

function labelOf(tool: string): string {
  const names: Record<string, string> = {
    knowledge_search: "检索科研知识库",
    source_read: "读取原文",
    deepseek_search: "联网搜索",
    deepseek_fetch: "抓取网页",
    academic_search: "学术文献检索",
    bash: "执行命令",
    read: "读取文件",
    write: "写入文件",
    edit: "编辑文件",
    grep: "搜索文件",
  };
  return names[tool] ?? tool;
}
