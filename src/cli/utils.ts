// ─── ChronoAI CLI — Utility Helpers ──────────────────────────────────────────

import type { TriggerSelector, TimelineDefinition } from '../types.js';
import { isReactionFrame } from '../utils.js';

/**
 * 从 TriggerSelector 中提取时间轴名称（处理 string / TimelineRef / {timeline,at} 三种形式）。
 */
export function resolveTriggerName(selector: TriggerSelector): string {
  if (typeof selector === 'string') return selector;
  if (
    typeof selector === 'object' &&
    selector !== null &&
    '__brand' in selector &&
    (selector as any).__brand === 'TimelineRef'
  ) {
    return (selector as any).name as string;
  }
  if (typeof selector === 'object' && selector !== null && 'timeline' in selector) {
    const tl = (selector as any).timeline;
    return typeof tl === 'string' ? tl : (tl as any).name;
  }
  throw new Error(`Invalid TriggerSelector: ${JSON.stringify(selector)}`);
}

/**
 * 从 TimelineDefinition 中提取 auto 的 triggers（如果 fill 是 ReactionFrame）。
 */
export function getAutoTriggers(def: TimelineDefinition): string[] | null {
  if (!def.fill) return null;
  if (!isReactionFrame(def.fill)) return null;
  return (Object.values((def.fill as any).triggers) as TriggerSelector[]).map(resolveTriggerName);
}

/**
 * 将 PromptFragmentDefinition.tags（string[] | Record<string,number>）规范化为 string[]。
 */
export function normalizeTags(tags: string[] | Record<string, number>): string[] {
  if (Array.isArray(tags)) return tags;
  return Object.keys(tags);
}

/**
 * 简单深度差异比较，返回变化路径列表。
 */
export function diffValues(
  before: unknown,
  after: unknown,
  path = ''
): Array<{ path: string; before: unknown; after: unknown }> {
  if (before === after) return [];

  // Primitive comparison
  if (typeof before !== 'object' || before === null || typeof after !== 'object' || after === null) {
    return [{ path, before, after }];
  }

  const changes: Array<{ path: string; before: unknown; after: unknown }> = [];

  if (Array.isArray(before) && Array.isArray(after)) {
    const len = Math.max(before.length, after.length);
    for (let i = 0; i < len; i++) {
      const subPath = `${path}[${i}]`;
      changes.push(...diffValues(before[i], after[i], subPath));
    }
  } else if (!Array.isArray(before) && !Array.isArray(after)) {
    const allKeys = new Set([
      ...Object.keys(before as Record<string, unknown>),
      ...Object.keys(after as Record<string, unknown>),
    ]);
    for (const key of allKeys) {
      const subPath = path ? `${path}.${key}` : key;
      changes.push(
        ...diffValues(
          (before as Record<string, unknown>)[key],
          (after as Record<string, unknown>)[key],
          subPath
        )
      );
    }
  } else {
    // One is array, other is object
    changes.push({ path, before, after });
  }

  return changes;
}

/**
 * 简单拓扑排序（Kahn 算法），输入 edges 为 [from → to] 的 id 对。
 * 返回排序后的节点列表；若存在环则将其添加到末尾。
 */
export function topologicalSort(
  nodes: string[],
  edges: Array<[string, string]>
): string[] {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node, 0);
    adjacency.set(node, []);
  }

  for (const [from, to] of edges) {
    if (!adjacency.has(from)) adjacency.set(from, []);
    adjacency.get(from)!.push(to);
    inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
  }

  const queue = nodes.filter((n) => (inDegree.get(n) ?? 0) === 0);
  const result: string[] = [];

  while (queue.length > 0) {
    const node = queue.shift()!;
    result.push(node);
    for (const next of adjacency.get(node) ?? []) {
      const d = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, d);
      if (d === 0) queue.push(next);
    }
  }

  // 有环节点追加到末尾（不报错，仍输出）
  for (const node of nodes) {
    if (!result.includes(node)) result.push(node);
  }

  return result;
}
