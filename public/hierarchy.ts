import type { ArchitectureDrill } from './browser-types.js';

// Resolve a bookmarked box and its immediate children without assuming order or depth.
export function getHierarchyLevel<Box extends { id: string; parentId: string | null }>(
  boxes: Box[], selectedId?: string,
) {
  const byId = new Map<string, Box>();
  const childCounts = new Map<string, number>();
  for (const box of boxes) {
    byId.set(box.id, box);
    if (box.parentId !== null)
      childCounts.set(box.parentId, (childCounts.get(box.parentId) || 0) + 1);
  }

  const trail: Box[] = [];
  const seen = new Set<string>();
  let id = selectedId || null;
  while (id !== null) {
    const box = byId.get(id);
    // A stale selection or malformed saved chain should still allow exploring the overview.
    if (!box || seen.has(id)) {
      trail.length = 0;
      break;
    }
    seen.add(id);
    trail.push(box);
    id = box.parentId;
  }
  trail.reverse();
  const current = trail.at(-1);
  const children = boxes.filter(
    // Top-level entries share a null parent.
    (box) => box.parentId === (current?.id ?? null),
  );
  return { trail, current, children, childCounts };
}

// Use the same local edge indices for routing, highlighting, dialogs, and Ask.
export function getArchitectureDrillLevel(drill: ArchitectureDrill, componentId?: string) {
  const { children, ...level } = getHierarchyLevel(drill.nodes, componentId);
  const visible = new Set(children.map(
    // The enclosing box itself belongs to the previous diagram.
    (node) => node.id,
  ));
  const edges = drill.edges.filter(
    // Never draw a connection to a component on another level.
    (edge) => visible.has(edge.from) && visible.has(edge.to),
  );

  return { ...drill, ...level, nodes: children, edges };
}

export type ArchitectureDrillLevel = ReturnType<typeof getArchitectureDrillLevel>;
