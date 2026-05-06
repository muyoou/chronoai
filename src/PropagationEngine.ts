// ─── ChronoAI Engine — Propagation Engine ────────────────────────────────────
//
// 两阶段传播模型：
//   阶段 1: 状态收敛 — 执行受影响的 AutoLink，直到图稳定
//   阶段 2: 命令规划 — 基于稳定态生成 CommandSheet

import type {
  TimelineFrame,
  WriteInstruction,
  PropagationResult,
  CommandSheet,
  EdgeContext,
  TriggerOrigin,
  Timepoint,
  CollectOptions,
  AutoLinkConfig,
  FrameValue,
  TimelineRef,
  ReadFn,
  ReadRange,
} from './types.js';
import { TimelineStore } from './TimelineStore.js';
import { DependencyGraph } from './DependencyGraph.js';
import { ObserverManager } from './ObserverManager.js';
import { resolveTimepoint, type TimepointContext } from './TimepointResolver.js';
import { PropagationAbortError } from './errors.js';
import { isTimelineRef, uid, resolveTriggerName } from './utils.js';

/** 从 TimelineRef | string 提取名称 */
function tlName(refOrName: TimelineRef | string): string {
  return typeof refOrName === 'string' ? refOrName : refOrName.name;
}

/** 从 _triggerMap 中预读取所有帧，构建 deps 对象 */
function buildDeps(
  triggerMap: Record<string, any>,
  store: TimelineStore,
  ctx: TimepointContext
): Record<string, TimelineFrame | null> {
  const deps: Record<string, TimelineFrame | null> = {};
  for (const [key, selector] of Object.entries(triggerMap)) {
    const name = resolveTriggerName(selector);
    // 对象形式 { timeline, at } 时使用指定的 at，否则默认 current
    const at = (typeof selector === 'object' && selector !== null && 'at' in selector)
      ? selector.at
      : undefined;
    const resolved = resolveTimepoint(at, ctx);
    deps[key] = store.readFrame(name, resolved);
  }
  return deps;
}

/** 判断第二参数是否为 ReadRange 对象 */
function isReadRange(arg: unknown): arg is ReadRange {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    !isTimelineRef(arg) &&
    ('from' in arg || 'to' in arg) &&
    !('offset' in arg) &&
    !('request' in arg)
  );
}

/** 构建支持 '*' 和 ReadRange 的扩展 read 函数 */
function buildReadFn(store: TimelineStore, ctx: TimepointContext): ReadFn {
  return ((refOrName: TimelineRef | string, atOrSelector?: Timepoint | '*' | ReadRange) => {
    const name = tlName(refOrName);
    if (atOrSelector === '*') {
      return store.readFrameRange(name, ctx.first, ctx.current);
    }
    if (isReadRange(atOrSelector)) {
      const from = resolveTimepoint(atOrSelector.from ?? 'first', ctx);
      const to = resolveTimepoint(atOrSelector.to ?? 'current', ctx);
      return store.readFrameRange(name, from, to);
    }
    const resolved = resolveTimepoint(atOrSelector, ctx);
    return store.readFrame(name, resolved);
  }) as ReadFn;
}

// ─── PropagationEngine ───────────────────────────────────────────────────────

export class PropagationEngine {
  constructor(
    private store: TimelineStore,
    private dag: DependencyGraph,
    private observers: ObserverManager
  ) {}

  /**
   * 执行一次完整的传播事务。
   *
   * 1. 写入起始帧
   * 2. 计算最小受影响子图
   * 3. 按拓扑顺序执行 AutoLink
   * 4. 迭代直到收敛
   * 5. 生成反应单
   */
  async propagate(
    writes: WriteInstruction[],
    ctx: TimepointContext
  ): Promise<PropagationResult> {
    const touchedKeyframes: TimelineFrame[] = [];
    const computedKeyframes: TimelineFrame[] = [];
    const changedTimelines = new Set<string>();

    // ── 阶段 0: 写入起始帧 ──────────────────────────────────────────────
    this.observers.emit('transaction:start', ctx.current);

    for (const write of writes) {
      const at = resolveTimepoint(write.at, ctx);
      const frame = this.store.writeKeyframe(
        write.timeline,
        write.value,
        at,
        {
          sourceType: write.sourceType ?? 'user',
          mode: write.mode,
        }
      );
      if (frame) {
        touchedKeyframes.push(frame);
        changedTimelines.add(write.timeline);
        this.observers.notifyKeyframeWrite(frame, ctx);
      }
    }

    // ── 阶段 1 & 2: 级联收敛 + 命令规划 ────────────────────────────────
    return this.cascadeAndFinalize(touchedKeyframes, computedKeyframes, changedTimelines, ctx);
  }

  /**
   * 重算指定 AutoLink（不触碰其上游，仅重新执行 compute 并级联下游）。
   */
  async recalculateAutoLink(
    autoLinkId: string,
    ctx: TimepointContext
  ): Promise<PropagationResult> {
    const reg = this.dag.getAutoLink(autoLinkId);
    if (!reg) {
      throw new Error(`AutoLink not found: ${autoLinkId}`);
    }

    const computedKeyframes: TimelineFrame[] = [];
    const changedTimelines = new Set<string>();

    this.observers.emit('transaction:start', ctx.current);

    // 以输入时间轴作为合成变更集，让 deps / trigger context 正常工作
    const syntheticChanged = new Set(reg.inputTimelines);
    await this.executeAutoLink(autoLinkId, reg.config, syntheticChanged, ctx, computedKeyframes, changedTimelines);

    // 从输出继续级联下游 + 命令规划
    return this.cascadeAndFinalize([], computedKeyframes, changedTimelines, ctx);
  }

  // ── 内部：执行单个 AutoLink ─────────────────────────────────────────────

  /**
   * 流式传播：在上游 feed() 时对声明了 streaming 选项的 AutoLink 同步执行 compute。
   * 结果以 status: 'streaming' 写入目标时间轴，并通知流式观察者。
   * 不触发完整 DAG 事务、不触发命令规划、仅做单级传播（不递归）。
   *
   * @param sourceTimelineName  发生 feed() 的源时间轴
   * @param ctx                 当前时间点上下文
   * @param feedCount           本次 feed 是该 streamer 的第几次 feed（从 1 开始）
   */
  propagateStreaming(
    sourceTimelineName: string,
    ctx: TimepointContext,
    feedCount: number
  ): void {
    const affected = this.dag.getAffectedAutoLinks(new Set([sourceTimelineName]));

    for (const afId of affected) {
      const reg = this.dag.getAutoLink(afId);
      if (!reg) continue;

      const config = reg.config;
      if (!config.streaming) continue;

      // 检查 every: N 节流
      if (typeof config.streaming === 'object') {
        const every = config.streaming.every;
        if (every > 0 && feedCount % every !== 0) continue;
      }

      // 构建 writer 上下文（写入时 status: 'streaming'）
      const writtenFrames: TimelineFrame[] = [];
      const writerCtx = this.createStreamingWriterEdgeContext(
        config,
        new Set([sourceTimelineName]),
        ctx,
        (frame) => { writtenFrames.push(frame); }
      );

      try {
        const result = config.compute(writerCtx);
        // 异步 compute 在 streaming 模式下不支持，直接跳过
        if (result instanceof Promise) {
          result.catch(() => {}); // 防止 unhandled rejection
          continue;
        }
      } catch {
        // streaming 传播中的错误静默跳过，不中断引擎
        continue;
      }

      // 通知流式观察者（不触发 DAG、不触发命令）
      for (const frame of writtenFrames) {
        this.observers.notifyStreamingUpdate(frame, ctx, false);
      }
    }
  }

  private async executeAutoLink(
    afId: string,
    config: AutoLinkConfig,
    currentChanged: Set<string>,
    ctx: TimepointContext,
    computedKeyframes: TimelineFrame[],
    changedTimelines: Set<string>
  ): Promise<void> {
    // when 守卫
    if (config.when) {
      const edgeContext = this.createEdgeContext(config, currentChanged, ctx);
      let passed = false;
      try { passed = config.when(edgeContext); } catch { passed = false; }
      if (!passed) {
        this.observers.emit('edge:skip', ctx.current, { id: afId });
        return;
      }
    }

    this.observers.emit('edge:trigger', ctx.current, { id: afId });

    const writtenFrames: TimelineFrame[] = [];
    const writerContext = this.createWriterEdgeContext(
      config, currentChanged, ctx,
      (frame) => { writtenFrames.push(frame); }
    );

    try {
      const result = config.compute(writerContext);

      if (result instanceof Promise) {
        if (config.asyncMode === 'detach') {
          result.catch(() => {});
        } else {
          if (config.timeout) {
            await Promise.race([
              result,
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Timeout after ${config.timeout}ms`)), config.timeout)
              ),
            ]);
          } else {
            await result;
          }
        }
      }

      for (const frame of writtenFrames) {
        computedKeyframes.push(frame);
        changedTimelines.add(frame.timeline);
        this.dag.declareOutput(afId, frame.timeline);
        this.observers.notifyKeyframeWrite(frame, ctx);
      }

      if (config.maxFrames != null && writtenFrames.length > 0) {
        const evictedTimelines = new Set<string>();
        for (const frame of writtenFrames) {
          if (!evictedTimelines.has(frame.timeline)) {
            evictedTimelines.add(frame.timeline);
            this.store.evictReactionFrames(frame.timeline, config.maxFrames);
          }
        }
      }
    } catch (error) {
      this.observers.emit('edge:error', ctx.current, { id: afId, error });

      const policy = config.failurePolicy ?? 'skip-edge';

      this.appendDiagnostics(ctx.current, {
        type: 'edge-error',
        edgeId: afId,
        error: String(error),
        timestamp: Date.now(),
      });

      if (policy === 'abort') {
        throw new PropagationAbortError(afId, error);
      }

      if (policy === 'fallback' && config.fallback) {
        try {
          const fallbackWritten: TimelineFrame[] = [];
          const fallbackCtx = this.createWriterEdgeContext(
            config, currentChanged, ctx,
            (frame) => fallbackWritten.push(frame)
          );
          config.fallback(fallbackCtx, error);
          for (const frame of fallbackWritten) {
            computedKeyframes.push(frame);
            changedTimelines.add(frame.timeline);
            this.dag.declareOutput(afId, frame.timeline);
            this.observers.notifyKeyframeWrite(frame, ctx);
          }

          if (config.maxFrames != null && fallbackWritten.length > 0) {
            const evictedTimelines = new Set<string>();
            for (const frame of fallbackWritten) {
              if (!evictedTimelines.has(frame.timeline)) {
                evictedTimelines.add(frame.timeline);
                this.store.evictReactionFrames(frame.timeline, config.maxFrames);
              }
            }
          }
        } catch {
          // fallback 也失败，降级为 skip-edge
        }
      }

      if (config.onError) {
        try {
          config.onError(
            this.createEdgeContext(config, currentChanged, ctx),
            error
          );
        } catch {
          // onError 不应影响引擎
        }
      }
    }
  }

  // ── 内部：级联收敛 + 命令规划 ───────────────────────────────────────────

  private async cascadeAndFinalize(
    touchedKeyframes: TimelineFrame[],
    computedKeyframes: TimelineFrame[],
    changedTimelines: Set<string>,
    ctx: TimepointContext
  ): Promise<PropagationResult> {
    // ── 阶段 1: 状态收敛 ────────────────────────────────────────────────
    let iterationCount = 0;
    const maxIterations = 100; // 安全阀

    while (changedTimelines.size > 0 && iterationCount < maxIterations) {
      iterationCount++;
      const currentChanged = new Set(changedTimelines);
      changedTimelines.clear();

      const affectedIds = this.dag.getAffectedAutoLinks(currentChanged);

      for (const afId of affectedIds) {
        const reg = this.dag.getAutoLink(afId);
        if (!reg) continue;
        await this.executeAutoLink(afId, reg.config, currentChanged, ctx, computedKeyframes, changedTimelines);
      }
    }

    // ── 阶段 2: 稳定态 & 命令规划 ──────────────────────────────────────
    const stableSnapshot = this.store.getStableSnapshot();
    this.observers.emit('transaction:settle', ctx.current, {
      touchedTimelines: [...new Set([...touchedKeyframes, ...computedKeyframes].map(f => f.timeline))],
    });

    // 收集所有被改变的时间轴（including computed）
    const allChanged = new Set([
      ...touchedKeyframes.map((f) => f.timeline),
      ...computedKeyframes.map((f) => f.timeline),
    ]);

    const commandSheets = await this.planCommands(allChanged, ctx);

    this.observers.emit('transaction:complete', ctx.current, {
      touchedKeyframes: touchedKeyframes.length,
      computedKeyframes: computedKeyframes.length,
      commandSheets: commandSheets.length,
    });

    return {
      touchedKeyframes,
      computedKeyframes,
      stableSnapshot,
      commandSheets,
      skippedCommands: [],
      blockedCommands: [],
      execute: async () => {
        // 由 Agent 实现
      },
    };
  }

  // ── 命令规划 ──────────────────────────────────────────────────────────────

  private async planCommands(
    changedTimelines: Set<string>,
    ctx: TimepointContext
  ): Promise<CommandSheet[]> {
    const affectedIds = this.dag.getAffectedCommands(changedTimelines);
    const sheets: CommandSheet[] = [];

    for (const rxId of affectedIds) {
      const reg = this.dag.getCommand(rxId);
      if (!reg) continue;

      const config = reg.config;
      const watchSelectors = config.watch ?? [...changedTimelines];
      const edgeContext = this.createReadOnlyEdgeContext(watchSelectors, changedTimelines, ctx);

      // when 守卫
      if (config.when) {
        try {
          if (!config.when(edgeContext)) {
            continue;
          }
        } catch {
          continue;
        }
      }

      // plan
      try {
        const planned = await config.plan(edgeContext);
        if (!planned) continue;

        const items = Array.isArray(planned) ? planned : [planned];
        for (const sheet of items) {
          this.observers.emit('command:plan', ctx.current, sheet);
          sheets.push(sheet);
        }
      } catch {
        // plan 失败不中断其它 reaction
      }
    }

    // 去重
    return this.dedupeCommands(sheets, affectedIds);
  }

  private dedupeCommands(sheets: CommandSheet[], commandIds: string[]): CommandSheet[] {
    const seen = new Set<string>();
    const result: CommandSheet[] = [];

    for (let i = 0; i < sheets.length; i++) {
      const sheet = sheets[i];
      const rxId = commandIds[i];
      const reg = this.dag.getCommand(rxId);

      let key: string;
      if (reg?.config.dedupeKey) {
        key = reg.config.dedupeKey(sheet);
      } else {
        key = `${sheet.kind}:${JSON.stringify(sheet.payload)}`;
      }

      if (seen.has(key)) continue;
      seen.add(key);
      result.push(sheet);
    }

    return result;
  }

  // ── EdgeContext 构建 ───────────────────────────────────────────────────────

  private createEdgeContext(
    config: { triggers: any[]; _triggerMap: Record<string, any> },
    changedTimelines: Set<string>,
    ctx: TimepointContext
  ): EdgeContext {
    const triggerOrigins = this.buildTriggerOrigins(config.triggers, changedTimelines, ctx);

    return {
      ...buildDeps(config._triggerMap, this.store, ctx),
      trigger: triggerOrigins[0] ?? this.emptyTrigger(ctx),
      triggers: triggerOrigins,
      read: buildReadFn(this.store, ctx),
      collect: <T>(options: CollectOptions<T>) => this.store.collect<T>(options, ctx),
      set: (() => {
        throw new Error('set not available in read-only context');
      }) as EdgeContext['set'],
    };
  }

  private createWriterEdgeContext(
    config: { triggers: any[]; _triggerMap: Record<string, any> },
    changedTimelines: Set<string>,
    ctx: TimepointContext,
    onWrite: (frame: TimelineFrame) => void
  ): EdgeContext {
    const triggerOrigins = this.buildTriggerOrigins(config.triggers, changedTimelines, ctx);

    return {
      ...buildDeps(config._triggerMap, this.store, ctx),
      trigger: triggerOrigins[0] ?? this.emptyTrigger(ctx),
      triggers: triggerOrigins,
      read: buildReadFn(this.store, ctx),
      collect: <T>(options: CollectOptions<T>) => this.store.collect<T>(options, ctx),
      set: ((refOrName: TimelineRef | string, value: any, at?: Timepoint) => {
        const name = tlName(refOrName);
        const resolved = resolveTimepoint(at, ctx);
        const frame = this.store.writeKeyframe(name, value, resolved, {
          sourceType: 'autoLinked',
          frameType: 'auto',
        });
        if (frame) onWrite(frame);
      }) as EdgeContext['set'],
    };
  }

  /** 流式传播专用的 writer 上下文：写入结果时 status 为 'streaming' */
  private createStreamingWriterEdgeContext(
    config: { triggers: any[]; _triggerMap: Record<string, any> },
    changedTimelines: Set<string>,
    ctx: TimepointContext,
    onWrite: (frame: TimelineFrame) => void
  ): EdgeContext {
    const triggerOrigins = this.buildTriggerOrigins(config.triggers, changedTimelines, ctx);

    return {
      ...buildDeps(config._triggerMap, this.store, ctx),
      trigger: triggerOrigins[0] ?? this.emptyTrigger(ctx),
      triggers: triggerOrigins,
      read: buildReadFn(this.store, ctx),
      collect: <T>(options: CollectOptions<T>) => this.store.collect<T>(options, ctx),
      set: ((refOrName: TimelineRef | string, value: any, at?: Timepoint) => {
        const name = tlName(refOrName);
        const resolved = resolveTimepoint(at, ctx);
        const frame = this.store.writeKeyframe(name, value, resolved, {
          sourceType: 'autoLinked',
          frameType: 'auto',
          status: 'streaming',
        });
        if (frame) onWrite(frame);
      }) as EdgeContext['set'],
    };
  }

  private createReadOnlyEdgeContext(
    watch: any[],
    changedTimelines: Set<string>,
    ctx: TimepointContext
  ): EdgeContext {
    const triggerOrigins = this.buildTriggerOrigins(watch, changedTimelines, ctx);

    return {
      trigger: triggerOrigins[0] ?? this.emptyTrigger(ctx),
      triggers: triggerOrigins,
      read: buildReadFn(this.store, ctx),
      collect: <T>(options: CollectOptions<T>) => this.store.collect<T>(options, ctx),
      set: (() => {
        throw new Error('set not available in Reaction context. Use plan() to generate CommandSheet.');
      }) as EdgeContext['set'],
    };
  }

  private buildTriggerOrigins(
    selectors: any[],
    changedTimelines: Set<string>,
    ctx: TimepointContext
  ): TriggerOrigin[] {
    const origins: TriggerOrigin[] = [];

    for (const sel of selectors) {
      let tlName: string;
      if (typeof sel === 'string') {
        tlName = sel;
      } else if (isTimelineRef(sel)) {
        tlName = sel.name;
      } else if (typeof sel === 'object' && 'timeline' in sel) {
        const tl = sel.timeline;
        tlName = typeof tl === 'string' ? tl : tl.name;
      } else {
        continue;
      }

      if (changedTimelines.has(tlName)) {
        origins.push({
          timeline: tlName,
          at: ctx.current,
          offset: (n: number) => ctx.current + n,
        });
      }
    }

    return origins;
  }

  private emptyTrigger(ctx: TimepointContext): TriggerOrigin {
    return {
      timeline: '',
      at: ctx.current,
      offset: (n: number) => ctx.current + n,
    };
  }

  private appendDiagnostics(requestIndex: number, entry: Record<string, unknown>): void {
    try {
      if (this.store.hasTimeline('request-diagnostics')) {
        const existing = this.store.readFrame<unknown[]>('request-diagnostics', requestIndex);
        const logs = Array.isArray(existing?.value) ? [...existing.value, entry] : [entry];
        this.store.writeKeyframe('request-diagnostics', logs, requestIndex, {
          sourceType: 'system',
        });
      }
    } catch {
      // 诊断写入失败不影响主流程
    }
  }
}
