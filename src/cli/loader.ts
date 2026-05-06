// ─── ChronoAI CLI — Agent Loader ─────────────────────────────────────────────
//
// 约定：用户在项目根目录（或 --entry 指定路径）创建 chronoai.config.ts/js，
// 默认导出一个同步或异步函数 () => Agent | Promise<Agent>。
//
// 示例 chronoai.config.ts:
//
//   import { Agent } from '@muyoo/ai-core';
//   import { MyFeature } from './src/features/index.js';
//
//   export default async function () {
//     const agent = new Agent();
//     agent.use(MyFeature);
//     agent.initialize();
//     return agent;
//   }

import { resolve, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import type { Agent } from '../Agent.js';

const DEFAULT_CONFIG_NAMES = [
  'chronoai.config.ts',
  'chronoai.config.js',
  'chronoai.config.mts',
  'chronoai.config.mjs',
];

/**
 * 从指定路径（或自动发现 chronoai.config.*）加载 Agent 实例。
 */
export async function loadAgent(entry?: string): Promise<Agent> {
  const configPath = resolveConfigPath(entry);

  let mod: unknown;
  try {
    // tsx/ts-node 运行时可直接 import TypeScript 文件
    mod = await import(configPath);
  } catch (err) {
    throw new Error(
      `Failed to load config file: ${configPath}\n` +
      `Tip: Run the CLI with tsx to support TypeScript entry files.\n` +
      `  npx tsx node_modules/.bin/chronoai inspect\n` +
      `Cause: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const factory = extractFactory(mod, configPath);
  const agent = await factory();

  if (!isAgent(agent)) {
    throw new Error(
      `Config file default export did not return an Agent instance: ${configPath}\n` +
      `Make sure you call agent.initialize() before returning.`
    );
  }

  return agent;
}

// ── Private Helpers ───────────────────────────────────────────────────────────

function resolveConfigPath(entry?: string): string {
  if (entry) {
    const abs = isAbsolute(entry) ? entry : resolve(process.cwd(), entry);
    if (!existsSync(abs)) {
      throw new Error(`Entry file not found: ${abs}`);
    }
    return `file://${abs}`;
  }

  for (const name of DEFAULT_CONFIG_NAMES) {
    const abs = resolve(process.cwd(), name);
    if (existsSync(abs)) {
      return `file://${abs}`;
    }
  }

  throw new Error(
    `No config file found. Create one of:\n` +
    DEFAULT_CONFIG_NAMES.map((n) => `  ${n}`).join('\n') +
    `\nOr pass --entry <file> to specify a custom entry.`
  );
}

function extractFactory(
  mod: unknown,
  configPath: string
): () => Agent | Promise<Agent> {
  if (
    typeof mod === 'object' &&
    mod !== null &&
    'default' in mod &&
    typeof (mod as Record<string, unknown>).default === 'function'
  ) {
    return (mod as { default: () => Agent | Promise<Agent> }).default;
  }

  // 兼容：导出 createAgent 命名函数
  if (
    typeof mod === 'object' &&
    mod !== null &&
    'createAgent' in mod &&
    typeof (mod as Record<string, unknown>).createAgent === 'function'
  ) {
    return (mod as { createAgent: () => Agent | Promise<Agent> }).createAgent;
  }

  throw new Error(
    `Config file must export a default function: ${configPath}\n` +
    `Example:\n` +
    `  export default async function() {\n` +
    `    const agent = new Agent();\n` +
    `    agent.use(MyFeature);\n` +
    `    agent.initialize();\n` +
    `    return agent;\n` +
    `  }`
  );
}

function isAgent(value: unknown): value is Agent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getRegistrations' in value &&
    typeof (value as Record<string, unknown>).getRegistrations === 'function' &&
    'getFeatureNames' in value &&
    typeof (value as Record<string, unknown>).getFeatureNames === 'function'
  );
}
