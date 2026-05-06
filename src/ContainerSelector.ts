// ─── ChronoAI Engine — ContainerSelector ─────────────────────────────────────
//
// 纯函数工具：从 PromptFragment 集合中按条件筛选、排序、截断。
// 零引擎依赖，可独立测试。
//
// TimelineStore 的 {% select %} 指令内部调用本模块；
// 用户也可通过 Agent.selectFragments() 或直接导入使用。

import type {
  PromptFragment,
  PromptFragmentContext,
  ContainerSelectOptions,
} from './types.js';

// ─── 核心选择函数 ────────────────────────────────────────────────────────────

/**
 * 从 PromptFragment 集合中按条件筛选、排序、截断。
 *
 * @param fragments 候选片段集合
 * @param options   选择条件
 * @param ctx       可选的上下文（用于动态 enabled 条件求值）
 * @returns 筛选后的片段列表
 */
export function selectFragments(
  fragments: PromptFragment[],
  options: ContainerSelectOptions,
  ctx?: PromptFragmentContext
): PromptFragment[] {
  let result = [...fragments];

  // ── 标签筛选 ──
  const targetTags = normalizeTags(options.tags);
  result = result.filter((f) => matchTags(f, targetTags));

  // ── 动态启用条件 ──
  if (ctx) {
    result = result.filter((f) => {
      if (!f.enabled) return true;
      return f.enabled(ctx);
    });
  }

  // ── 权重阈值 ──
  if (options.threshold !== undefined) {
    const strategy = options.weightStrategy ?? 'max';
    result = result.filter(
      (f) => computeCombinedWeight(f, targetTags, strategy) >= options.threshold!
    );
  }

  // ── 排序 ──
  if (options.sort) {
    const { by, order } = options.sort;
    const desc = order === 'desc';
    const strategy = options.weightStrategy ?? 'max';

    result.sort((a, b) => {
      let va: number;
      let vb: number;
      if (by === 'priority') {
        va = a.priority ?? 0;
        vb = b.priority ?? 0;
      } else {
        // weight
        va = computeCombinedWeight(a, targetTags, strategy);
        vb = computeCombinedWeight(b, targetTags, strategy);
      }
      return desc ? vb - va : va - vb;
    });
  }

  // ── 截断 ──
  if (options.limit !== undefined) {
    result = result.slice(0, options.limit);
  }

  return result;
}

/**
 * 选择片段并拼合为字符串（便捷方法）。
 */
export function selectAndJoin(
  fragments: PromptFragment[],
  options: ContainerSelectOptions,
  ctx?: PromptFragmentContext,
  separator = '\n'
): string {
  return selectFragments(fragments, options, ctx)
    .map((f) => f.content)
    .join(separator);
}

// ─── 标签匹配 ────────────────────────────────────────────────────────────────

/**
 * 标准化标签输入为数组。
 */
function normalizeTags(tags: string | string[]): string[] {
  return Array.isArray(tags) ? tags : [tags];
}

/**
 * 检查片段是否匹配目标标签（任一匹配即通过）。
 */
function matchTags(fragment: PromptFragment, targetTags: string[]): boolean {
  const fragmentTags = Array.isArray(fragment.tags)
    ? fragment.tags
    : Object.keys(fragment.tags);

  return targetTags.some((tag) => fragmentTags.includes(tag));
}

// ─── 权重计算 ────────────────────────────────────────────────────────────────

/**
 * 获取片段在指定标签上的权重。
 */
function getTagWeight(fragment: PromptFragment, tag: string): number {
  if (Array.isArray(fragment.tags)) {
    return fragment.tags.includes(tag) ? 1.0 : 0;
  }
  return fragment.tags[tag] ?? 0;
}

/**
 * 根据多标签权重组合策略计算最终权重。
 */
function computeCombinedWeight(
  fragment: PromptFragment,
  tags: string[],
  strategy: 'max' | 'avg' | 'sum'
): number {
  const weights = tags.map((t) => getTagWeight(fragment, t));

  switch (strategy) {
    case 'max':
      return Math.max(...weights);
    case 'sum':
      return weights.reduce((a, b) => a + b, 0);
    case 'avg':
      return weights.length > 0
        ? weights.reduce((a, b) => a + b, 0) / weights.length
        : 0;
  }
}
