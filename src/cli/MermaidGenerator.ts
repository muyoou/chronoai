// ─── ChronoAI CLI — Mermaid Diagram Generator ────────────────────────────────
//
// ChronoAISchema → Mermaid flowchart（用于 chronoai graph 命令）
//
// 生成三种图：
//   timeline  — 以时间轴为节点，autoLink 为边（默认）
//   feature   — 以 Feature 为节点，跨 Feature 引用为边
//   full      — 时间轴 + autoLink 节点完整 DAG

import type { ChronoAISchema } from './types.js';

export type MermaidGraphMode = 'timeline' | 'feature' | 'full';

/**
 * 从 Schema 生成 Mermaid 图定义。
 * @param schema 由 exportSchema 产生的 Schema 对象
 * @param mode 图模式（timeline / feature / full）
 */
export function generateMermaid(
  schema: ChronoAISchema,
  mode: MermaidGraphMode = 'timeline'
): string {
  switch (mode) {
    case 'timeline': return timelineGraph(schema);
    case 'feature':  return featureGraph(schema);
    case 'full':     return fullDagGraph(schema);
  }
}

// ── timeline 模式 ─────────────────────────────────────────────────────────────
// 节点 = 时间轴  边 = "输入时间轴 --[autoLink id]--> 输出时间轴"

function timelineGraph(schema: ChronoAISchema): string {
  const lines: string[] = ['flowchart TD'];

  // 节点定义
  for (const [name, tl] of Object.entries(schema.timelines)) {
    const label = escapeLabel(name);
    const shape = tl.isPrompt ? `["${label} [prompt]"]` : `["${label}"]`;
    lines.push(`  ${nodeId(name)}${shape}`);
  }

  lines.push('');

  // 边定义
  for (const edge of schema.dag.edges) {
    const fromId = nodeId(edge.from);
    const toId = nodeId(edge.to);
    const label = edge.kind === 'auto' ? ' ' : ` |${escapeLabel(edge.via)}| `;
    lines.push(`  ${fromId} -->${label}${toId}`);
  }

  // 样式：按 Feature 分组着色
  lines.push('');
  const featureColors = generateColors(schema.features.length);
  schema.features.forEach((feat, i) => {
    if (feat.ownedTimelines.length === 0) return;
    const color = featureColors[i] ?? '#f0f0f0';
    lines.push(`  subgraph ${escapeLabel(feat.name)}`);
    for (const tl of feat.ownedTimelines) {
      lines.push(`    ${nodeId(tl)}`);
    }
    lines.push(`  end`);
    lines.push(`  style ${escapeLabel(feat.name)} fill:${color},stroke:#333`);
  });

  return lines.join('\n');
}

// ── feature 模式 ──────────────────────────────────────────────────────────────
// 节点 = Feature  边 = 跨 Feature 的时间轴引用

function featureGraph(schema: ChronoAISchema): string {
  const lines: string[] = ['flowchart LR'];

  // Feature 节点
  for (const feat of schema.features) {
    lines.push(`  ${nodeId(feat.name)}["${escapeLabel(feat.name)}"]`);
  }

  lines.push('');

  // 构建 timeline → ownerFeature 映射
  const timelineOwner = new Map<string, string>();
  for (const feat of schema.features) {
    for (const tl of feat.ownedTimelines) {
      timelineOwner.set(tl, feat.name);
    }
  }

  // 跨 Feature 边：Feature A ref B 的 timeline → A depends on B
  const edgeSet = new Set<string>();
  for (const feat of schema.features) {
    for (const ref of feat.refTimelines) {
      const owner = timelineOwner.get(ref);
      if (owner && owner !== feat.name) {
        const key = `${owner}-->${feat.name}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          lines.push(`  ${nodeId(owner)} -->|"${escapeLabel(ref)}"| ${nodeId(feat.name)}`);
        }
      }
    }
    // autoLink 触发（从 trigger 的 owner → current feature）
    for (const autoLinkId of feat.autoLinkIds) {
      const autoLink = schema.autoLinks.find((d) => d.id === autoLinkId);
      if (!autoLink) continue;
      for (const trigger of autoLink.triggers) {
        const owner = timelineOwner.get(trigger);
        if (owner && owner !== feat.name) {
          const key = `${owner}--D-->${feat.name}`;
          if (!edgeSet.has(key)) {
            edgeSet.add(key);
            lines.push(`  ${nodeId(owner)} -.->|"autoLink"| ${nodeId(feat.name)}`);
          }
        }
      }
    }
  }

  return lines.join('\n');
}

// ── full DAG 模式 ──────────────────────────────────────────────────────────────
// 节点 = 时间轴（圆角）+ autoLink（菱形）  完整 DAG

function fullDagGraph(schema: ChronoAISchema): string {
  const lines: string[] = ['flowchart TD'];

  // 时间轴节点（圆角矩形）
  for (const name of Object.keys(schema.timelines)) {
    const tl = schema.timelines[name]!;
    const label = tl.isPrompt ? `${name}\\n[prompt]` : name;
    lines.push(`  ${nodeId(name)}("${escapeLabel(label)}")`);
  }

  lines.push('');

  // AutoLink 节点（菱形）
  for (const autoLink of schema.autoLinks) {
    const shortId = autoLink.id.startsWith('__autoLink_') ? autoLink.id.slice(11) : autoLink.id;
    lines.push(`  ${nodeId(autoLink.id)}{{"${escapeLabel(shortId)}"}}`);
  }

  lines.push('');

  // 边：trigger → autoLink → output
  for (const autoLink of schema.autoLinks) {
    for (const trigger of autoLink.triggers) {
      lines.push(`  ${nodeId(trigger)} --> ${nodeId(autoLink.id)}`);
    }
    for (const output of autoLink.outputs) {
      lines.push(`  ${nodeId(autoLink.id)} --> ${nodeId(output)}`);
    }
  }

  return lines.join('\n');
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** 将任意字符串转换为合法的 Mermaid 节点 ID */
function nodeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

function escapeLabel(text: string): string {
  return text.replace(/"/g, "'");
}

function generateColors(count: number): string[] {
  const palette = [
    '#dbeafe', '#dcfce7', '#fef9c3', '#fce7f3',
    '#ede9fe', '#ffedd5', '#e0f2fe', '#f0fdf4',
  ];
  return Array.from({ length: count }, (_, i) => palette[i % palette.length]!);
}
