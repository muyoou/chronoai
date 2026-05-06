// ─── ChronoAI Engine — Dependency Graph (DAG) ────────────────────────────────
//
// 构建、验证和拓扑排序 AutoLink 的依赖图。
// 支持 priority 排序、环检测、多写冲突检测。

import type { AutoLinkConfig, CommandConfig } from './types.js';
import { DAGCycleError, MultipleWriterConflictError } from './errors.js';
import { resolveTriggerName } from './utils.js';

// ─── 内部类型 ─────────────────────────────────────────────────────────────

export interface RegisteredAutoLink {
  config: AutoLinkConfig;
  /** 此边的 trigger（输入）时间轴名集合 */
  inputTimelines: Set<string>;
  /** 此边的 output（keyframe写入）时间轴名集合——由运行时推断填充 */
  outputTimelines: Set<string>;
  /** 归属 Feature 名 */
  featureName?: string;
}

export interface RegisteredCommand {
  config: CommandConfig;
  watchTimelines: Set<string> | null;
  featureName?: string;
}

// ─── DependencyGraph ─────────────────────────────────────────────────────────

export class DependencyGraph {
  /** id → RegisteredAutoLink */
  private autoLinks = new Map<string, RegisteredAutoLink>();
  /** id → RegisteredCommand */
  private commands = new Map<string, RegisteredCommand>();
  /** timeline name → 写入此时间轴的 AutoLink id 集合 */
  private writerMap = new Map<string, Set<string>>();
  /** 缓存的拓扑排序结果 */
  private _sortedOrder: string[] | null = null;

  /**
   * 动态提示词时间轴的依赖映射：prompt timeline name → 它依赖的时间轴名集合。
   * 用于传播时将脏标记穿透动态提示词时间轴向下游传递。
   */
  private promptDeps = new Map<string, Set<string>>();

  /**
   * 动态提示词时间轴的反向映射：被依赖的时间轴 → 依赖它的动态提示词时间轴集合。
   */
  private promptReverseDeps = new Map<string, Set<string>>();

  // ── 动态提示词依赖注册 ────────────────────────────────────────────────────

  /**
   * 注册动态提示词时间轴的依赖关系（由 Agent 在注册时间轴时调用）。
   * @param promptName 动态提示词时间轴名
   * @param dependencies 动态提示词中引用的时间轴名列表
   */
  registerPromptDeps(promptName: string, dependencies: string[]): void {
    const depSet = new Set(dependencies);
    this.promptDeps.set(promptName, depSet);

    for (const dep of depSet) {
      let reverseSet = this.promptReverseDeps.get(dep);
      if (!reverseSet) {
        reverseSet = new Set();
        this.promptReverseDeps.set(dep, reverseSet);
      }
      reverseSet.add(promptName);
    }

    this._sortedOrder = null;
  }

  /** 检查时间轴是否为已注册的动态提示词时间轴 */
  isPrompt(name: string): boolean {
    return this.promptDeps.has(name);
  }

  /**
   * 给定被改变的时间轴集合，扩展出因动态提示词依赖而间接受影响的时间轴。
   * 动态提示词时间轴不产生实际帧，但它的"脏"状态需要传递给下游消费者。
   */
  expandPromptChanges(changedTimelines: Set<string>): Set<string> {
    const expanded = new Set(changedTimelines);
    for (const changed of changedTimelines) {
      const prompts = this.promptReverseDeps.get(changed);
      if (prompts) {
        for (const p of prompts) {
          expanded.add(p);
        }
      }
    }
    return expanded;
  }

  // ── 注册 ──────────────────────────────────────────────────────────────────

  registerAutoLink(config: AutoLinkConfig, featureName?: string): void {
    const id = config.id!;
    const inputTimelines = new Set(config.triggers.map(resolveTriggerName));
    this.autoLinks.set(id, {
      config,
      inputTimelines,
      outputTimelines: new Set(),
      featureName,
    });
    this._sortedOrder = null;
  }

  registerCommand(config: CommandConfig, featureName?: string): void {
    const id = config.id!;
    const watchTimelines = config.watch
      ? new Set(config.watch.map(resolveTriggerName))
      : null;
    this.commands.set(id, { config, watchTimelines, featureName });
  }

  /** 声明某个 AutoLink 写入了某条时间轴（运行时推断或显式 to） */
  declareOutput(autoLinkId: string, timelineName: string): void {
    const af = this.autoLinks.get(autoLinkId);
    if (af) {
      af.outputTimelines.add(timelineName);
    }
    let writers = this.writerMap.get(timelineName);
    if (!writers) {
      writers = new Set();
      this.writerMap.set(timelineName, writers);
    }
    writers.add(autoLinkId);
    this._sortedOrder = null;
  }

  // ── 校验 ──────────────────────────────────────────────────────────────────

  /**
   * 验证 DAG 合法性：
   * 1. 无环
   * 2. 同一目标帧的多写者 priority 不同
   */
  validate(): void {
    // 1. 环检测
    this.topologicalSort();

    // 2. 多写冲突检测
    for (const [timeline, writerIds] of this.writerMap) {
      if (writerIds.size <= 1) continue;
      const priorities = new Map<number, string[]>();
      for (const wid of writerIds) {
        const af = this.autoLinks.get(wid);
        const p = af?.config.priority ?? 0;
        const arr = priorities.get(p) ?? [];
        arr.push(wid);
        priorities.set(p, arr);
      }
      for (const [, writers] of priorities) {
        if (writers.length > 1) {
          throw new MultipleWriterConflictError(timeline, writers);
        }
      }
    }
  }

  // ── 拓扑排序 ──────────────────────────────────────────────────────────────

  /**
   * 对所有 AutoLink 进行拓扑排序。
   * 依据：edge A 的输出是 edge B 的输入 → A 在 B 之前。
   * 同层级按 priority 降序排列（高优先级先执行）。
   */
  topologicalSort(): string[] {
    if (this._sortedOrder) return this._sortedOrder;

    // 构建邻接表和入度表
    const ids = [...this.autoLinks.keys()];
    const adj = new Map<string, Set<string>>();
    const inDegree = new Map<string, number>();

    for (const id of ids) {
      adj.set(id, new Set());
      inDegree.set(id, 0);
    }

    // edge A → edge B: A 的 outputTimelines ∩ B 的 inputTimelines
    for (const [idA, afA] of this.autoLinks) {
      for (const [idB, afB] of this.autoLinks) {
        if (idA === idB) continue;
        for (const out of afA.outputTimelines) {
          if (afB.inputTimelines.has(out)) {
            if (!adj.get(idA)!.has(idB)) {
              adj.get(idA)!.add(idB);
              inDegree.set(idB, (inDegree.get(idB) ?? 0) + 1);
            }
          }
        }
      }
    }

    // Kahn 算法 + priority 排序
    const queue: string[] = [];
    for (const id of ids) {
      if ((inDegree.get(id) ?? 0) === 0) queue.push(id);
    }
    // 按 priority 降序排列
    queue.sort((a, b) => {
      const pa = this.autoLinks.get(a)!.config.priority ?? 0;
      const pb = this.autoLinks.get(b)!.config.priority ?? 0;
      return pb - pa;
    });

    const result: string[] = [];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      result.push(current);

      const neighbors = [...(adj.get(current) ?? [])];
      for (const next of neighbors) {
        const d = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, d);
        if (d === 0) {
          queue.push(next);
          // 维持排序
          queue.sort((a, b) => {
            const pa = this.autoLinks.get(a)!.config.priority ?? 0;
            const pb = this.autoLinks.get(b)!.config.priority ?? 0;
            return pb - pa;
          });
        }
      }
    }

    if (result.length !== ids.length) {
      // 找到环中的节点
      const remaining = ids.filter((id) => !visited.has(id));
      throw new DAGCycleError(remaining);
    }

    this._sortedOrder = result;
    return result;
  }

  // ── 查询 ──────────────────────────────────────────────────────────────────

  /** 给定被改变的时间轴集合，返回受影响的 AutoLink id 列表（拓扑序）。 */
  getAffectedAutoLinks(changedTimelines: Set<string>): string[] {
    const sorted = this.topologicalSort();
    const affected = new Set<string>();
    // 扩展动态提示词依赖：如果 hp 变了，依赖 hp 的动态提示词时间轴也视为“变了”
    const propagatedTimelines = this.expandPromptChanges(new Set(changedTimelines));

    for (const id of sorted) {
      const af = this.autoLinks.get(id)!;
      let triggered = false;
      for (const input of af.inputTimelines) {
        if (propagatedTimelines.has(input)) {
          triggered = true;
          break;
        }
      }
      if (triggered) {
        affected.add(id);
        // 此边的输出也加入传播集
        for (const out of af.outputTimelines) {
          propagatedTimelines.add(out);
        }
      }
    }

    return sorted.filter((id) => affected.has(id));
  }

  /** 给定被改变的时间轴集合，返回受影响的 Reaction id 列表。 */
  getAffectedCommands(changedTimelines: Set<string>): string[] {
    // 扩展动态提示词依赖
    const expanded = this.expandPromptChanges(changedTimelines);
    const result: string[] = [];
    for (const [id, reaction] of this.commands) {
      if (!reaction.watchTimelines) {
        // 无 watch → 每次收敛后都评估
        result.push(id);
        continue;
      }
      for (const watched of reaction.watchTimelines) {
        if (expanded.has(watched)) {
          result.push(id);
          break;
        }
      }
    }
    // 按 priority 降序
    result.sort((a, b) => {
      const pa = this.commands.get(a)!.config.priority ?? 0;
      const pb = this.commands.get(b)!.config.priority ?? 0;
      return pb - pa;
    });
    return result;
  }

  getAutoLink(id: string): RegisteredAutoLink | undefined {
    return this.autoLinks.get(id);
  }

  getCommand(id: string): RegisteredCommand | undefined {
    return this.commands.get(id);
  }

  getAllAutoLinkIds(): string[] {
    return [...this.autoLinks.keys()];
  }

  getAllCommandIds(): string[] {
    return [...this.commands.keys()];
  }
}
