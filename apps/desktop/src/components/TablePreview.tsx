import { useState } from "react";

interface PreviewTable { name: string; rows: string[][]; truncated: boolean }
export interface TableData { kind: "table"; headerRow: boolean; tables: PreviewTable[]; truncated: boolean }

function columnLabel(index: number): string {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}

export function TablePreview({ data }: { data: TableData }) {
  const [active, setActive] = useState(0);
  const table = data.tables[active];
  if (!table) return null;
  const width = table.rows.reduce((max, row) => Math.max(max, row.length), 0);
  const rows = data.headerRow ? table.rows.slice(1) : table.rows;
  return (
    <div className="file-preview-sheet">
      <div className="file-preview-sheet-toolbar">
        {!data.headerRow && <label>工作表 <select value={active} onChange={(event) => setActive(Number(event.target.value))}>
          {data.tables.map((sheet, index) => <option key={index} value={index}>{sheet.name}</option>)}
        </select></label>}
        <span className="hint">已显示 {rows.length} 行 · {width} 列</span>
      </div>
      {width === 0 ? <div className="hint">没有可预览的单元格。</div> : (
        <div className="file-preview-grid" tabIndex={0} role="region" aria-label={`${table.name} 表格内容`} key={active}>
          <table>
            <thead><tr><th scope="col" aria-label="行号">#</th>{Array.from({ length: width }, (_, c) => <th scope="col" key={c}>{data.headerRow ? table.rows[0]?.[c] || columnLabel(c) : columnLabel(c)}</th>)}</tr></thead>
            <tbody>{rows.map((row, r) => (
              <tr key={r}><th scope="row">{r + (data.headerRow ? 2 : 1)}</th>{Array.from({ length: width }, (_, c) => <td key={c}>{row[c] ?? ""}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {data.truncated && <p className="hint">{table.truncated ? "此表格只显示部分行、列或单元格内容。" : "文件还有未显示的工作表或内容。"}请用「打开」查看完整文件。</p>}
    </div>
  );
}
