import type { Conversation, User } from "../lib/types.js";
import { IconBook, IconChat, IconGear, IconPlus, IconShield } from "./Icons.js";

export type View = "chat" | "library" | "settings" | "admin";

export function Sidebar(props: {
  user: User;
  view: View;
  conversations: Conversation[];
  activeId: string | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onView: (view: View) => void;
  onLogout: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">C</div>
        <div>
          <h1>CitrusScholar</h1>
          <span>科研工作台 v3</span>
        </div>
      </div>
      <button className="new-chat" onClick={props.onNew}>
        <IconPlus /> 新建会话
      </button>
      <nav className="side-nav">
        <button className={`nav-item ${props.view === "chat" ? "active" : ""}`} onClick={() => props.onView("chat")}>
          <IconChat /> 会话
        </button>
        <button className={`nav-item ${props.view === "library" ? "active" : ""}`} onClick={() => props.onView("library")}>
          <IconBook /> 资料库
        </button>
        <button className={`nav-item ${props.view === "settings" ? "active" : ""}`} onClick={() => props.onView("settings")}>
          <IconGear /> 设置
        </button>
        {props.user.role === "admin" && (
          <button className={`nav-item ${props.view === "admin" ? "active" : ""}`} onClick={() => props.onView("admin")}>
            <IconShield /> 系统管理
          </button>
        )}
      </nav>
      <div className="section-label">历史会话</div>
      <div className="convo-list">
        {props.conversations.map((conversation) => (
          <button
            key={conversation.id}
            className={`convo ${conversation.id === props.activeId ? "active" : ""}`}
            onClick={() => props.onOpen(conversation.id)}
          >
            <strong>{conversation.title || "未命名会话"}</strong>
            <span>{new Date(conversation.updatedAt).toLocaleString("zh-CN", { hour12: false })}</span>
          </button>
        ))}
        {!props.conversations.length && <div className="hint">还没有会话</div>}
      </div>
      <div className="side-footer">
        <div className="user-chip">
          <span className="dot" />
          {props.user.display_name || props.user.username}
          {props.user.role === "admin" ? " · 管理员" : ""}
        </div>
        <button className="btn ghost" onClick={props.onLogout}>
          退出登录
        </button>
      </div>
    </aside>
  );
}
