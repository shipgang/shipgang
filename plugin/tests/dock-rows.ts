import type { RenderNode } from "claude-code";

export function paneAt(bodyColumns: number, bodyRows: number, placement: "dock" | "inline" = "dock") {
  return {
    plugin: "shipgang", component: "Pane", requestId: "shipgang", surface: "terminal",
    props: { title: "ShipGang", isFocused: true, bodyColumns, placement, scroll: { offset: 0, bodyRows }, view: {} },
  } as const;
}

export function fieldInsets(node: RenderNode, inset = 0): number[] {
  if (typeof node === "string") return [];
  if (node.type === "Input") return [inset];
  if (node.type !== "Box") return [];
  const { children = [], props = {} } = node;
  const side = Number(props.paddingX ?? props.padding ?? 0);
  const edges = Number(props.paddingLeft ?? side) + Number(props.paddingRight ?? side) + (props.borderStyle ? 2 : 0);
  return children.flatMap(child => fieldInsets(child, inset + edges));
}

// The host exposes the tree, not painted cells. Count explicit card lines, not soft wraps.
export function dockRows(node: RenderNode): number {
  if (typeof node === "string") return 1;
  if (node.type === "Input") return Number(node.props.rows ?? 1);
  if (node.type === "Button") {
    const card = node.children?.find(child => typeof child !== "string" && child.type === "Box");
    return card ? dockRows(card) : node.props.label.split("\n").length;
  }
  if (node.type !== "Box") return 1;
  const { children = [], props = {} } = node;
  const heights = children.map(dockRows);
  const body = props.flexDirection === "column"
    ? heights.reduce((a, b) => a + b, 0) + Math.max(0, heights.length - 1) * Number(props.gap ?? 0)
    : Math.max(0, ...heights);
  const padding = Number(props.paddingY ?? props.padding ?? 0);
  return body + 2 * padding + Number(props.marginTop ?? 0) + Number(props.marginBottom ?? 0) + (props.borderStyle ? 2 : 0);
}
