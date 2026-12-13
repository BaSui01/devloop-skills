import type { FileIndexNode, GraphData, NavPageId } from "./types.js";
import {
  boxSection,
  emptyState,
  esc,
  fileName,
  lineItem,
  linkTo,
} from "./format.js";
import { t } from "./i18n.js";

export function buildFileIndex(
  graph: GraphData,
  previousSelected?: string,
): { fileIndex: FileIndexNode[]; selected: string | undefined } {
  const fileIndex: FileIndexNode[] = graph.files.map((path, id) => ({
    path,
    id,
    incoming: [],
    outbound: [],
  }));

  for (const [a, b, n, kind, line] of graph.links) {
    if (!fileIndex[a] || !fileIndex[b]) continue;
    fileIndex[a].outbound.push({ id: b, n, kind, line });
    fileIndex[b].incoming.push({ id: a, n, kind, line });
  }

  for (const node of fileIndex) {
    node.incoming.sort((a, b) => b.n - a.n);
    node.outbound.sort((a, b) => b.n - a.n);
  }

  const degree = (n: FileIndexNode): number =>
    Math.min(3, n.incoming.length, n.outbound.length) * 100000 +
    n.outbound.length +
    n.incoming.length;

  const prefer =
    fileIndex.find((n) => n.path === previousSelected) ??
    fileIndex.reduce<FileIndexNode | null>(
      (best, n) => (!best || degree(n) > degree(best) ? n : best),
      null,
    );

  return { fileIndex, selected: prefer?.path };
}

function renderGraphNode(
  files: string[],
  id: number,
  main = false,
): string {
  const path = files[id] ?? "";
  const parts = path.split("/");
  const dir = parts.slice(0, -1).join("/") || "./";
  const title = `<b>${esc(fileName(path))}</b><small>${esc(dir)}</small>`;
  return main
    ? `<div class="focus" title="${esc(path)}">${title}</div>`
    : `<button type="button" data-node="${id}" title="${esc(path)}">${title}</button>`;
}

export function renderDiagram(
  graph: GraphData,
  fileIndex: FileIndexNode[],
  selected: string | undefined,
  currentPage: NavPageId,
  canGoBack = false,
): string {
  const node = fileIndex.find((n) => n.path === selected);
  if (!node || !graph.available) {
    return emptyState(
      t("尚未建立文件图谱，先在项目根目录运行", "File graph is not built yet. Run in project root:"),
      "devloop-skills graph",
    );
  }

  const lanes = [node.incoming, node.outbound];
  const routes = lanes.flatMap((side, i) =>
    side.slice(0, 3).map((edge, index, group) => {
      const y = 50 + (index - (group.length - 1) / 2) * 35;
      return `<path data-wire="${edge.id}" d="M${i ? 74 : 26},${y} C${i ? 69 : 31},${y} ${i ? 69 : 31},50 ${i ? 63 : 37},50" />`;
    }),
  );

  const column = (side: FileIndexNode["incoming"]): string => {
    const visible = side.slice(0, 3);
    const overflow =
      side.length > 3
        ? `<span class="lane-more">+${side.length - 3} ${t("更多", "more")}</span>`
        : "";
    return `<div class="lane">${
      visible.map((e) => renderGraphNode(graph.files, e.id)).join("") ||
      `<span>${t("暂无关联", "None")}</span>`
    }${overflow}</div>`;
  };

  const backBtn = canGoBack
    ? `<button type="button" class="map-back" data-graph-back="1">← ${t("返回上一个", "Back")}</button>`
    : "";
  const expand =
    currentPage === "home" ? linkTo("graph", t("展开图谱", "Open graph")) : "";

  return `<div class="map">
    <div class="legend"><span>${t("引用方", "Callers")} (${node.incoming.length})</span><span>${t("当前文件", "Selected")}</span><span>${t("依赖项", "Dependencies")} (${node.outbound.length})</span></div>
    <div class="wires">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${routes.join("")}</svg>
      ${column(node.incoming)}${renderGraphNode(graph.files, node.id, true)}${column(node.outbound)}
    </div>
    <div class="mapfoot"><span>${esc(selected ?? "")}</span><div class="mapfoot-actions">${backBtn}${expand}</div></div>
  </div>`;
}

export function renderRelations(
  graph: GraphData,
  fileIndex: FileIndexNode[],
  selected: string | undefined,
): string {
  const node = fileIndex.find((n) => n.path === selected);
  if (!node) return "";
  const sections: Array<[string, FileIndexNode["incoming"]]> = [
    [t("引用方", "Callers"), node.incoming],
    [t("依赖项", "Dependencies"), node.outbound],
  ];
  return `<div class="split">${sections
    .map(([title, entries]) =>
      boxSection(
        `${title} (${entries.length})`,
        entries
          .map(
            (e) =>
              `<button type="button" class="relation" data-node="${e.id}">${esc(graph.files[e.id] ?? "")}<small>${esc(e.kind)} · ${e.n} ${t("处", "refs")}${e.line ? " · L" + e.line : ""}</small></button>`,
          )
          .join("") || emptyState(t("未发现相关记录", "No related entries")),
      ),
    )
    .join("")}</div>`;
}

export function renderGraphPage(
  graph: GraphData,
  fileIndex: FileIndexNode[],
  selected: string | undefined,
  canGoBack: boolean,
  searchable: <T>(
    items: T[],
    render: (item: T) => string,
    toSearchText: (item: T) => string,
    placeholder: string,
    blank: string,
  ) => string,
): string {
  const options = fileIndex.map(({ path, id }) => ({ path, id }));
  const listHtml = searchable(
    options,
    ({ path, id }) =>
      `<button type="button" class="relation" data-node="${id}">${esc(path)}</button>`,
    (item) => item.path,
    t("搜索文件路径", "Search file path"),
    emptyState(t("暂无文件", "No files indexed")),
  );
  const warnings = graph.warnings.length
    ? boxSection(
        t("分析提示", "Warnings"),
        graph.warnings.map((item) => lineItem(item)).join(""),
      )
    : "";

  return `<div class="workspace">
    <section class="box">${listHtml}</section>
    <div>
      <div id="map">${renderDiagram(graph, fileIndex, selected, "graph", canGoBack)}</div>
      <div id="relations">${renderRelations(graph, fileIndex, selected)}</div>
    </div>
  </div>${warnings}`;
}
