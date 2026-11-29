export interface Scenario {
  id: string;
  title: string;
  hint: string;
  icon: "table" | "book" | "chart" | "shield";
  prompt: string;
}

/** Four research scenes. Retrieval is not a scene: it lives inside every conversation. */
export const SCENARIOS: Scenario[] = [
  {
    id: "data-audit",
    title: "数据审查",
    hint: "缺失 / 异常 / 重复 / 边界检查",
    icon: "table",
    prompt:
      "请使用 data-audit Skill 审查我上传的这份实验数据：先检查缺失值、重复样本、异常值与边界值、字段类型与单位一致性，再给出可复现的检查规则（Pandera 优先），最后生成一份审查报告和必要的图表。数据文件我会在下一步提供。",
  },
  {
    id: "reference-verification",
    title: "文献核验",
    hint: "题名 / 作者 / 年份 / DOI 真实比对",
    icon: "book",
    prompt:
      "请使用文献核验 Skill 核对下面这批参考文献：逐条比对题名、作者、年份、期刊与 DOI 是否真实一致，用 Crossref/OpenAlex 证据说明，输出「一致 / 近似 / 不一致」及修正建议，禁止编造。我会把文献列表粘贴在下一条消息。",
  },
  {
    id: "figure",
    title: "科研绘图",
    hint: "Nature 风格图件（SVG/PNG/PDF）",
    icon: "chart",
    prompt:
      "请使用科研绘图 Skill 画一张 Nature 风格的图：先确认数据与图型（我会提供数据），注意配色、字号、线宽与面板标注规范；输出 SVG、PNG、PDF 三个格式，并说明每张图的统计与坐标含义。",
  },
  {
    id: "integrity",
    title: "科研诚信",
    hint: "图表 / 数据 / 引用一致性检查",
    icon: "shield",
    prompt:
      "请做一次科研诚信检查：检查我提供的摘要或图表中的数据、引用与结论是否一致，指出潜在剽窃、图像复用或统计异常，并给出证据位置与合规的改写/引用方式。只基于我提供的材料与可核验文献，不要臆测。",
  },
];

export const SCENARIO_BY_ID: Record<string, Scenario> = Object.fromEntries(SCENARIOS.map((s) => [s.id, s]));
