#!/usr/bin/env node
// ─── ChronoAI CLI — Entry Point ──────────────────────────────────────────────
//
// 用法：
//   chronoai inspect  [--entry <file>] [--output <file>]
//   chronoai graph    [--entry <file>] [--mode timeline|feature|full] [--output <file>]
//   chronoai export   [--entry <file>] [--output <file>]
//   chronoai validate <manifest-file>
//   chronoai diff     <manifest1> <manifest2>
//
// 要求首行 shebang：Node 20+ 支持 ESM，tsx 支持直接运行 TypeScript。

import { Command } from 'commander';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';

import { loadAgent } from './loader.js';
import { exportSchema } from './SchemaExporter.js';
import { generateMermaid, type MermaidGraphMode } from './MermaidGenerator.js';
import { exportManifest } from './ManifestExporter.js';
import { validateManifest } from './ManifestValidator.js';
import { diffValues } from './utils.js';

const program = new Command();

program
  .name('chronoai')
  .description('ChronoAI Engine CLI — inspect, visualize, and export your AI agent schema')
  .version('0.1.0');

// ─── inspect ─────────────────────────────────────────────────────────────────

program
  .command('inspect')
  .description('从 Agent 导出静态 Schema JSON（供 VSCode 插件 / 可视化工具使用）')
  .option('-e, --entry <file>', 'Agent 入口文件（默认自动发现 chronoai.config.ts）')
  .option('-o, --output <file>', '输出路径（默认 .chronoai/schema.json）')
  .action(async (opts: { entry?: string; output?: string }) => {
    try {
      console.log('Loading Agent...');
      const agent = await loadAgent(opts.entry);

      console.log('Exporting schema...');
      const schema = exportSchema(agent);

      const outPath = resolve(process.cwd(), opts.output ?? '.chronoai/schema.json');
      await ensureDir(dirname(outPath));
      await writeFile(outPath, JSON.stringify(schema, null, 2), 'utf-8');

      console.log(`✓ Schema exported → ${outPath}`);
      console.log(
        `  Features: ${schema.features.length}  ` +
        `Timelines: ${Object.keys(schema.timelines).length}  ` +
        `Derives: ${schema.autoLinks.length}  ` +
        `Reactions: ${schema.reactions.length}  ` +
        `Fragments: ${Object.keys(schema.fragments).length}`
      );
    } catch (err) {
      exitError(err);
    }
  });

// ─── graph ────────────────────────────────────────────────────────────────────

program
  .command('graph')
  .description('生成 Mermaid DAG 流程图（timeline / feature / full 三种模式）')
  .option('-e, --entry <file>', 'Agent 入口文件')
  .option('-m, --mode <mode>', 'timeline（默认）| feature | full', 'timeline')
  .option('-o, --output <file>', '输出路径（默认打印到 stdout）')
  .action(async (opts: { entry?: string; mode?: string; output?: string }) => {
    try {
      const validModes: MermaidGraphMode[] = ['timeline', 'feature', 'full'];
      const mode = (opts.mode ?? 'timeline') as MermaidGraphMode;
      if (!validModes.includes(mode)) {
        throw new Error(`Invalid mode "${mode}". Choose from: ${validModes.join(', ')}`);
      }

      console.error('Loading Agent...');
      const agent = await loadAgent(opts.entry);

      console.error('Building schema...');
      const schema = exportSchema(agent);

      const mermaid = generateMermaid(schema, mode);

      if (opts.output) {
        const outPath = resolve(process.cwd(), opts.output);
        await ensureDir(dirname(outPath));
        await writeFile(outPath, mermaid, 'utf-8');
        console.error(`✓ Mermaid graph (${mode}) → ${outPath}`);
      } else {
        // 输出到 stdout，可以重定向
        process.stdout.write(mermaid + '\n');
      }
    } catch (err) {
      exitError(err);
    }
  });

// ─── export ───────────────────────────────────────────────────────────────────

program
  .command('export')
  .description('将 Agent 序列化为 Manifest JSON（函数用 $code 占位）')
  .option('-e, --entry <file>', 'Agent 入口文件')
  .option('-o, --output <file>', '输出路径（默认 .chronoai/manifest.json）')
  .action(async (opts: { entry?: string; output?: string }) => {
    try {
      console.log('Loading Agent...');
      const agent = await loadAgent(opts.entry);

      console.log('Exporting manifest...');
      const manifest = exportManifest(agent);

      const outPath = resolve(process.cwd(), opts.output ?? '.chronoai/manifest.json');
      await ensureDir(dirname(outPath));
      await writeFile(outPath, JSON.stringify(manifest, null, 2), 'utf-8');

      console.log(`✓ Manifest exported → ${outPath}`);

      const stubCount = countCodeStubs(manifest as unknown as Record<string, unknown>);
      if (stubCount > 0) {
        console.log(`  Note: ${stubCount} function(s) replaced with $code stubs (non-serializable)`);
      }
    } catch (err) {
      exitError(err);
    }
  });

// ─── validate ─────────────────────────────────────────────────────────────────

program
  .command('validate <manifest>')
  .description('校验 manifest.json 结构合法性')
  .action(async (manifestPath: string) => {
    try {
      const fullPath = resolve(process.cwd(), manifestPath);
      const raw = JSON.parse(await readFile(fullPath, 'utf-8')) as unknown;
      const result = validateManifest(raw);

      if (result.warnings.length > 0) {
        for (const w of result.warnings) {
          console.warn(`  WARN ${w.path}: ${w.message}`);
        }
      }

      if (result.valid) {
        console.log(`✓ Manifest is valid: ${fullPath}`);
        process.exit(0);
      } else {
        console.error(`✗ Manifest has ${result.errors.length} error(s):`);
        for (const e of result.errors) {
          console.error(`  ERROR ${e.path}: ${e.message}`);
        }
        process.exit(1);
      }
    } catch (err) {
      exitError(err);
    }
  });

// ─── diff ─────────────────────────────────────────────────────────────────────

program
  .command('diff <manifest1> <manifest2>')
  .description('对比两个 manifest 文件的差异')
  .option('--json', '以 JSON 格式输出 diff 结果')
  .action(async (m1Path: string, m2Path: string, opts: { json?: boolean }) => {
    try {
      const p1 = resolve(process.cwd(), m1Path);
      const p2 = resolve(process.cwd(), m2Path);

      const raw1 = JSON.parse(await readFile(p1, 'utf-8')) as unknown;
      const raw2 = JSON.parse(await readFile(p2, 'utf-8')) as unknown;

      const changes = diffValues(raw1, raw2);

      if (opts.json) {
        process.stdout.write(JSON.stringify(changes, null, 2) + '\n');
        return;
      }

      if (changes.length === 0) {
        console.log('✓ Manifests are identical');
        return;
      }

      console.log(`${changes.length} change(s) between manifests:\n`);
      for (const change of changes) {
        const before = JSON.stringify(change.before);
        const after = JSON.stringify(change.after);
        if (change.before === undefined) {
          console.log(`  + ${change.path}: ${after}`);
        } else if (change.after === undefined) {
          console.log(`  - ${change.path}: ${before}`);
        } else {
          console.log(`  ~ ${change.path}`);
          console.log(`      before: ${before}`);
          console.log(`      after:  ${after}`);
        }
      }
    } catch (err) {
      exitError(err);
    }
  });

// ── Helpers ───────────────────────────────────────────────────────────────────

async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

function exitError(err: unknown): never {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

function countCodeStubs(obj: unknown, count = { n: 0 }): number {
  if (typeof obj !== 'object' || obj === null) return count.n;
  if ((obj as Record<string, unknown>)['kind'] === 'function' &&
      (obj as Record<string, unknown>)['serializable'] === false) {
    count.n++;
    return count.n;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    countCodeStubs(v, count);
  }
  return count.n;
}

// ── Main ──────────────────────────────────────────────────────────────────────

program.parse(process.argv);
