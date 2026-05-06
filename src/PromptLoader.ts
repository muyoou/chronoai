// ─── ChronoAI Engine — .prompt 文件格式解析器 ────────────────────────────────
//
// 纯字符串解析，不依赖任何运行环境（Node.js / 浏览器通用）。
// 文件 I/O 由调用方负责：readFileSync(path) → parsePromptFile(raw)

import type { PromptFragmentDefinition } from './types.js';

export interface PromptFileResult {
  id: string;
  definition: PromptFragmentDefinition;
}

/**
 * 解析 .prompt 文件字符串，返回可直接传给 usePromptFragment 的结果。
 *
 * 文件格式：
 * ```
 * ---
 * name: fragment_id
 * tags: [tag1, tag2]
 * priority: 90
 * ---
 * 正文内容，支持 {{ variable }} 和 {% select %} 语法
 * ```
 *
 * @param raw   文件原始字符串（由调用方负责读取）
 * @param hint  可选的来源提示（用于错误信息，如文件路径）
 */
export function parsePromptFile(raw: string, hint?: string): PromptFileResult {
  const source = hint ?? '<unknown>';

  const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
  if (!fmMatch) {
    throw new Error(`Invalid .prompt file format: ${source}`);
  }

  const [, frontmatter, body] = fmMatch;
  const meta = parseSimpleYaml(frontmatter);

  if (!meta.name || typeof meta.name !== 'string') {
    throw new Error(`Missing "name" in .prompt frontmatter: ${source}`);
  }

  let tags: string[] = [];
  if (Array.isArray(meta.tags)) {
    tags = meta.tags;
  } else if (typeof meta.tags === 'string') {
    tags = [meta.tags];
  }

  return {
    id: meta.name,
    definition: {
      content: body.trim(),
      tags,
      priority: typeof meta.priority === 'number' ? meta.priority : undefined,
      metadata: meta.metadata as Record<string, unknown> | undefined,
    },
  };
}

// ── 简易 YAML 解析器（仅支持 .prompt frontmatter 的子集） ───────────────────

function parseSimpleYaml(yaml: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const line of yaml.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rawValue = trimmed.slice(colonIdx + 1).trim();
    result[key] = parseYamlValue(rawValue);
  }
  return result;
}

function parseYamlValue(raw: string): unknown {
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1);
    return inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(parseYamlScalar);
  }
  return parseYamlScalar(raw);
}

function parseYamlScalar(raw: string): unknown {
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1);
  }
  const num = Number(raw);
  if (!isNaN(num) && raw !== '') return num;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null' || raw === '~') return null;
  return raw;
}
