import { useLocale } from "../lib/locale.js";

export function ContextRing({ used, total }: { used: number | null; total: number }) {
  const { t, language } = useLocale();
  const known = used !== null && Number.isFinite(used) && Number.isFinite(total) && used >= 0 && total > 0;
  const ratio = known ? Math.min(used / total, 1) : 0;
  const radius = 12;
  const circumference = 2 * Math.PI * radius;
  const label = known ? `${Math.round(ratio * 100)}%` : "–";
  return (
    <div className="ring" title={known ? `${t("上下文", "Context")} ${used.toLocaleString(language)} / ${total.toLocaleString(language)} tokens` : t("上下文用量未知", "Context usage is unknown")}>
      <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
        <circle cx="15" cy="15" r={radius} fill="none" stroke="var(--line)" strokeWidth="3" />
        <circle
          cx="15"
          cy="15"
          r={radius}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${circumference * ratio} ${circumference}`}
        />
      </svg>
      <span>{label}</span>
    </div>
  );
}
