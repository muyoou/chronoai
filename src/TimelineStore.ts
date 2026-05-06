// ─── ChronoAI Engine — Timeline Store ─────────────────────────────────────────
//
// 管理所有时间轴的帧存储、读取（含补间）、写入、collect。
// 不关心 DAG 或传播——纯数据存储层。

import type {
  TimelineDefinition,
  TimelineFrame,
  TimelineFill,
  TimelineRetain,
  FrameSourceType,
  FrameStatus,
  FrameType,
  FrameValue,
  Timepoint,
  CollectOptions,
  TimelineRef,
  KeyframeWriteMode,
  TransactionSnapshot,
  CompiledPrompt,
  PromptVariable,
  ContainerSelectDirective,
  PromptFragment,
  PromptFragmentContext,
  ReadFn,
  LazyFrame,
  LazyContext,
  IntervalFill,
  CustomFill,
  CustomFillContext,
} from './types.js';
import { uid, inferValueType, isTimelineRef, isReactionFrame, isLazyFrame, isIntervalFill, isCustomFill } from './utils.js';
import { resolveTimepoint, type TimepointContext } from './TimepointResolver.js';
import {
  TimelineNotFoundError,
  PromptCompilationError,
} from './errors.js';

// ─── 内部类型 ─────────────────────────────────────────────────────────────

interface StoredTimeline<T = any> {
  definition: TimelineDefinition<T>;
  /** requestIndex → frame */
  frames: Map<number, TimelineFrame<T>>;
}

// ─── TimelineStore ───────────────────────────────────────────────────────────

export class TimelineStore {
  /** 已注册的时间轴 */
  private timelines = new Map<string, StoredTimeline>();

  /** 全局快照版本计数 */
  private snapshotVersion = 0;

  /** 编译后的动态提示词缓存：timeline name → CompiledPrompt */
  private compiledPrompts = new Map<string, CompiledPrompt>();

  /** 外部注入的 PromptFragment 注册表引用（由 Agent 设置） */
  private fragmentRegistry: Map<string, PromptFragment> | null = null;

  /** 设置 PromptFragment 注册表引用 */
  setFragmentRegistry(registry: Map<string, PromptFragment>): void {
    this.fragmentRegistry = registry;
  }

  // ── 时间轴注册 ────────────────────────────────────────────────────────────

  /** 注册一条时间轴定义（首次声明为准） */
  registerTimeline<T>(def: TimelineDefinition<T>): void {
    if (!this.timelines.has(def.name)) {
      this.timelines.set(def.name, {
        definition: def as TimelineDefinition,
        frames: new Map(),
      });

      // 如果是动态提示词时间轴，编译并缓存
      const promptStr = def.prompt;
      if (promptStr !== undefined) {
        this.compiledPrompts.set(def.name, this.compilePrompt(def.name, promptStr));
      }
    }
  }

  hasTimeline(name: string): boolean {
    return this.timelines.has(name);
  }

  getDefinition(name: string): TimelineDefinition | undefined {
    return this.timelines.get(name)?.definition;
  }

  getAllTimelineNames(): string[] {
    return [...this.timelines.keys()];
  }

  /** 检查时间轴是否为动态提示词类型 */
  isPromptTimeline(name: string): boolean {
    return this.compiledPrompts.has(name);
  }

  /** 获取动态提示词时间轴的编译结果（用于 DAG 依赖注册） */
  getCompiledPrompt(name: string): CompiledPrompt | undefined {
    return this.compiledPrompts.get(name);
  }

  // ── 写入 ──────────────────────────────────────────────────────────────────

  /**
   * 写入关键帧，返回写入的帧（或 null 表示 init 模式跳过）。
   */
  writeKeyframe<T = FrameValue>(
    timelineName: string,
    value: T,
    requestIndex: number,
    options?: {
      sourceType?: FrameSourceType;
      mode?: KeyframeWriteMode;
      status?: FrameStatus;
      frameType?: FrameType;
      metadata?: Record<string, unknown>;
    }
  ): TimelineFrame<T> | null {
    const stored = this.timelines.get(timelineName);
    if (!stored) throw new TimelineNotFoundError(timelineName);

    const mode = options?.mode ?? 'replace';
    const existing = stored.frames.get(requestIndex);

    // init 模式：已存在关键帧则跳过
    if (mode === 'init' && existing) {
      return null;
    }

    const now = Date.now();
    const version = existing ? existing.version + 1 : 1;

    const frame: TimelineFrame<T> = {
      id: uid('f'),
      timeline: timelineName,
      requestIndex,
      version,
      value,
      valueType: inferValueType(value),
      frameType: options?.frameType ?? 'key',
      sourceType: options?.sourceType ?? 'feature',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      status: options?.status ?? 'settled',
      metadata: options?.metadata,
    };

    stored.frames.set(requestIndex, frame as TimelineFrame);

    return frame;
  }

  // ── 读取 ──────────────────────────────────────────────────────────────────

  /**
   * 读取帧（含 fill 填充求值）。
   * 模板时间轴在此处惰性求值。
   * ReactionFrame 不在此处执行，由 PropagationEngine 在传播时主动计算。
   */
  readFrame<T = FrameValue>(
    timelineName: string,
    requestIndex: number
  ): TimelineFrame<T> | null {
    const stored = this.timelines.get(timelineName);
    if (!stored) throw new TimelineNotFoundError(timelineName);

    // ── 动态提示词时间轴：惰性求值 ──
    const compiled = this.compiledPrompts.get(timelineName);
    if (compiled) {
      // 如果有关键帧（手动写入覆盖了动态提示词），优先返回关键帧
      const keyframe = stored.frames.get(requestIndex) as TimelineFrame<T> | undefined;
      if (keyframe) return keyframe;

      // fragment 模式：从注册表中取 content 作为提示词
      const fragmentId = stored.definition.fragment;
      const promptToEvaluate = fragmentId
        ? this.resolveFragmentPrompt(fragmentId)
        : compiled;

      if (promptToEvaluate) {
        const value = this.evaluatePrompt(promptToEvaluate, requestIndex) as T;
        return this.createFillFrame<T>(timelineName, requestIndex, value);
      }

      return null;
    }

    // ── 普通时间轴：原有逻辑 ──

    // 1. 直接命中关键帧
    const keyframe = stored.frames.get(requestIndex) as TimelineFrame<T> | undefined;
    if (keyframe) return keyframe;

    // 2. fill 填充策略（仅惰性类型：none / hold / TweenFunction）
    const fill = this.resolveFill<T>(stored);
    const fillValue = this.computeFill<T>(stored, requestIndex, fill);

    if (fillValue !== null) {
      return this.createFillFrame<T>(timelineName, requestIndex, fillValue);
    }

    // 3. defaultValue
    if (stored.definition.defaultValue !== undefined) {
      return this.createFillFrame<T>(
        timelineName,
        requestIndex,
        stored.definition.defaultValue as T
      );
    }

    return null;
  }

  /**
   * 读取帧（仅关键帧，不做补间）。
   */
  readKeyframe<T = FrameValue>(
    timelineName: string,
    requestIndex: number
  ): TimelineFrame<T> | null {
    const stored = this.timelines.get(timelineName);
    if (!stored) return null;
    return (stored.frames.get(requestIndex) as TimelineFrame<T>) ?? null;
  }

  /**
   * 读取 [fromIndex, toIndex] 范围内每个时间点的帧。
   * 对每个位置调用 readFrame（含 fill 求值），无值则为 null。
   */
  readFrameRange<T = FrameValue>(
    timelineName: string,
    fromIndex: number,
    toIndex: number
  ): (TimelineFrame<T> | null)[] {
    const result: (TimelineFrame<T> | null)[] = [];
    for (let i = fromIndex; i <= toIndex; i++) {
      result.push(this.readFrame<T>(timelineName, i));
    }
    return result;
  }

  /**
   * collect：批量读取多条时间轴的多个时间点关键帧。
   * 按时间点遍历，每个时间点内按 select 顺序展开。
   */
  collect<T = any>(options: CollectOptions<T>, ctx: TimepointContext): T[] {
    const result: T[] = [];
    const selectNames = options.select.map((s) =>
      typeof s === 'string' ? s : (s as TimelineRef).name
    );

    // 确定时间点范围
    let indices: number[];
    if (options.at) {
      indices = options.at.map((tp) => resolveTimepoint(tp, ctx));
    } else {
      const from = resolveTimepoint(options.from ?? 'first', ctx);
      const to = resolveTimepoint(options.to ?? 'current', ctx);
      const step = options.step ?? 1;
      indices = [];
      for (let i = from; i <= to; i += step) {
        indices.push(i);
      }
    }

    for (const idx of indices) {
      // ── merge 模式：每个时间点合并所有轨道为一条记录 ────────────────────
      if (options.merge) {
        const values: Partial<Record<string, any>> = {};
        for (const tlName of selectNames) {
          const frame = this.readKeyframe(tlName, idx);
          if (frame && frame.value !== null && frame.value !== undefined) {
            values[tlName] = frame.value;
          }
        }
        // 至少有一个轨道有值才调用 merge
        if (Object.keys(values).length > 0) {
          const merged = options.merge(values, idx);
          if (merged !== null && merged !== undefined) {
            result.push(merged);
          }
        }
        continue;
      }

      // ── 默认模式：每个 (时间点, 轨道) 各输出一条 ───────────────────────
      for (const tlName of selectNames) {
        const frame = this.readKeyframe(tlName, idx);
        if (!frame || frame.value === null || frame.value === undefined) continue;

        const mapper = options.map?.[tlName];
        if (mapper) {
          result.push(mapper(frame.value, idx));
        } else {
          result.push(frame.value as T);
        }
      }
    }

    return result;
  }

  // ── 快照 ──────────────────────────────────────────────────────────────────

  /** 创建当前存储的逻辑快照 */
  createSnapshot(): TransactionSnapshot {
    const baseline = new Map<string, Map<number, number>>();
    for (const [name, stored] of this.timelines) {
      const versionMap = new Map<number, number>();
      for (const [idx, frame] of stored.frames) {
        versionMap.set(idx, frame.version);
      }
      baseline.set(name, versionMap);
    }
    return { version: ++this.snapshotVersion, baseline };
  }

  /** 获取完整的稳定态快照 */
  getStableSnapshot(): Map<string, Map<number, TimelineFrame>> {
    const snapshot = new Map<string, Map<number, TimelineFrame>>();
    for (const [name, stored] of this.timelines) {
      snapshot.set(name, new Map(stored.frames));
    }
    return snapshot;
  }

  // ── 回滚 ──────────────────────────────────────────────────────────────────

  /** 回滚指定时间点的所有帧 */
  rollbackRequest(requestIndex: number): void {
    for (const stored of this.timelines.values()) {
      stored.frames.delete(requestIndex);
    }
  }

  /** 批量回滚：丢弃 (from, to] 范围内所有帧（from 不含，to 含） */
  rollbackRange(fromExclusive: number, toInclusive: number): void {
    for (const stored of this.timelines.values()) {
      for (const idx of stored.frames.keys()) {
        if (idx > fromExclusive && idx <= toInclusive) {
          stored.frames.delete(idx);
        }
      }
    }
  }

  /** 清空指定时间轴的所有帧（用于 restore 全量还原模式） */
  clearKeyframes(timelineName: string): void {
    const stored = this.timelines.get(timelineName);
    if (stored) {
      stored.frames.clear();
    }
  }

  /**
   * 在 advance 后根据各时间轴的 retain 策略清理帧。
   * currentTimepoint 为 advance 后的新指针位置。
   */
  applyRetainPolicy(currentTimepoint: number): void {
    for (const stored of this.timelines.values()) {
      const retain = stored.definition.retain ?? 'all';
      if (retain === 'all') continue;

      if (retain === 0) {
        // 每次 advance 后清空
        stored.frames.clear();
      } else {
        // 保留最近 retain 个时间点的帧
        const cutoff = currentTimepoint - retain;
        for (const idx of stored.frames.keys()) {
          if (idx < cutoff) {
            stored.frames.delete(idx);
          }
        }
      }
    }
  }

  /** 删除帧（用于 stream abort） */
  removeFrame(timelineName: string, requestIndex: number): void {
    const stored = this.timelines.get(timelineName);
    if (stored) {
      stored.frames.delete(requestIndex);
    }
  }

  /**
   * 淘汰指定时间轴上最旧的反应帧，使 frameType='auto' 的帧数量不超过 maxFrames。
   * 按时间点升序淘汰（FIFO）。
   */
  evictReactionFrames(timelineName: string, maxFrames: number): void {
    const stored = this.timelines.get(timelineName);
    if (!stored) return;

    // 收集所有 auto 帧的时间点，按升序排列
    const autoIndices: number[] = [];
    for (const [idx, frame] of stored.frames) {
      if (frame.frameType === 'auto') {
        autoIndices.push(idx);
      }
    }

    if (autoIndices.length <= maxFrames) return;

    autoIndices.sort((a, b) => a - b);
    const evictCount = autoIndices.length - maxFrames;
    for (let i = 0; i < evictCount; i++) {
      stored.frames.delete(autoIndices[i]);
    }
  }

  /** 获取某时间轴某请求位置帧的版本号 */
  getFrameVersion(timelineName: string, requestIndex: number): number | undefined {
    return this.timelines.get(timelineName)?.frames.get(requestIndex)?.version;
  }

  // ── 内部方法 ──────────────────────────────────────────────────────────────

  /**
   * 解析时间轴的惰性 fill 策略。
   * ReactionFrame 不参与惰性求值，返回 'none'。
   * LazyFrame 保留——读取时按需计算。
   */
  private resolveFill<T>(stored: StoredTimeline): TimelineFill<T> {
    const def = stored.definition;
    // fill 优先，兼容旧的 tween
    const fill = (def.fill ?? def.tween ?? 'none') as TimelineFill<T>;
    // ReactionFrame 是主动计算，不在读取时惰性求值
    if (isReactionFrame(fill)) return 'none';
    // LazyFrame 保留，在 computeFill 中处理
    return fill;
  }

  private computeFill<T>(
    stored: StoredTimeline,
    at: number,
    fill: TimelineFill<T>
  ): T | null {
    if (fill === 'none') return null;

    if (fill === 'hold') {
      // 找前一个最近的关键帧
      let best: TimelineFrame | null = null;
      for (const [idx, frame] of stored.frames) {
        if (idx <= at && (!best || idx > best.requestIndex)) {
          best = frame;
        }
      }
      return best ? (best.value as T) : null;
    }

    if (isLazyFrame(fill)) {
      return this.computeLazyFrame<T>(fill as LazyFrame<T>, at);
    }

    if (typeof fill === 'function') {
      // 寻找前后关键帧
      let prev: { value: T; at: number } | null = null;
      let next: { value: T; at: number } | null = null;

      for (const [idx, frame] of stored.frames) {
        if (idx < at) {
          if (!prev || idx > prev.at) {
            prev = { value: frame.value as T, at: idx };
          }
        } else if (idx > at) {
          if (!next || idx < next.at) {
            next = { value: frame.value as T, at: idx };
          }
        }
      }

      return fill(prev, next, at);
    }

    if (isIntervalFill(fill)) {
      const { interval, count: rawCount } = fill as IntervalFill<T>;
      const count = rawCount ?? interval; // 默认全填充

      // 找前一个关键帧的位置和值
      let prevAt: number | null = null;
      let prevValue: T | null = null;
      for (const [idx, frame] of stored.frames) {
        if (idx < at && (prevAt === null || idx > prevAt)) {
          prevAt = idx;
          prevValue = frame.value as T;
        }
      }
      if (prevValue === null || prevAt === null) return null;

      // 计算在当前周期中的偏移（0-indexed，从 prevAt 后第一个位置起）
      const offset = (at - prevAt - 1) % interval;
      return offset < count ? prevValue : null;
    }

    if (isCustomFill(fill)) {
      // 找前后关键帧
      let prev: { value: T; at: number } | null = null;
      let next: { value: T; at: number } | null = null;
      for (const [idx, frame] of stored.frames) {
        if (idx < at) {
          if (!prev || idx > prev.at) prev = { value: frame.value as T, at: idx };
        } else if (idx > at) {
          if (!next || idx < next.at) next = { value: frame.value as T, at: idx };
        }
      }

      // 复用 lazyDepth 防止无限递归
      if (this.lazyDepth >= TimelineStore.MAX_LAZY_DEPTH) {
        throw new Error(
          `CustomFill 递归深度超过 ${TimelineStore.MAX_LAZY_DEPTH} 层，可能存在循环依赖`,
        );
      }

      const tpCtx = { current: at, latest: at, first: 1 };
      this.lazyDepth++;
      try {
        const ctx: CustomFillContext<T> = {
          at,
          prev,
          next,
          read: ((refOrName: any, atOrSelector?: any) => {
            const name = isTimelineRef(refOrName) ? refOrName.name : refOrName;
            if (atOrSelector === '*') {
              return this.readFrameRange(name, 1, at);
            }
            if (
              typeof atOrSelector === 'object' &&
              atOrSelector !== null &&
              ('from' in atOrSelector || 'to' in atOrSelector)
            ) {
              const from = atOrSelector.from != null ? resolveTimepoint(atOrSelector.from, tpCtx) : 1;
              const to = atOrSelector.to != null ? resolveTimepoint(atOrSelector.to, tpCtx) : at;
              return this.readFrameRange(name, from, to);
            }
            const resolved = atOrSelector != null ? resolveTimepoint(atOrSelector, tpCtx) : at;
            return this.readFrame(name, resolved);
          }) as ReadFn,
          collect: <U>(options: CollectOptions<U>) => this.collect<U>(options, tpCtx),
        };
        return (fill as CustomFill<T>).compute(ctx);
      } finally {
        this.lazyDepth--;
      }
    }

    return null;
  }

  // ── LazyFrame 求值 ──────────────────────────────────────────────────────

  /** LazyFrame 递归深度计数器，防止无限递归 */
  private lazyDepth = 0;
  private static readonly MAX_LAZY_DEPTH = 10;

  private computeLazyFrame<T>(lazy: LazyFrame<T>, at: number): T | null {
    if (this.lazyDepth >= TimelineStore.MAX_LAZY_DEPTH) {
      throw new Error(
        `LazyFrame 递归深度超过 ${TimelineStore.MAX_LAZY_DEPTH} 层，可能存在循环依赖`,
      );
    }

    // 构建最小 TimepointContext（用于 collect 内部的 resolveTimepoint）
    const tpCtx = { current: at, latest: at, first: 1 };

    this.lazyDepth++;
    try {
      const ctx: LazyContext = {
        at,
        read: ((refOrName: any, atOrSelector?: any) => {
          const name = isTimelineRef(refOrName) ? refOrName.name : refOrName;
          if (atOrSelector === '*') {
            return this.readFrameRange(name, 1, at);
          }
          if (typeof atOrSelector === 'object' && atOrSelector !== null && ('from' in atOrSelector || 'to' in atOrSelector)) {
            const from = atOrSelector.from != null ? resolveTimepoint(atOrSelector.from, tpCtx) : 1;
            const to = atOrSelector.to != null ? resolveTimepoint(atOrSelector.to, tpCtx) : at;
            return this.readFrameRange(name, from, to);
          }
          const resolved = atOrSelector != null ? resolveTimepoint(atOrSelector, tpCtx) : at;
          return this.readFrame(name, resolved);
        }) as ReadFn,
        collect: <U>(options: import('./types.js').CollectOptions<U>) => {
          return this.collect<U>(options, tpCtx);
        },
      };

      const value = lazy.compute(ctx);
      return value !== undefined ? value : null;
    } finally {
      this.lazyDepth--;
    }
  }

  private createFillFrame<T>(
    timelineName: string,
    requestIndex: number,
    value: T
  ): TimelineFrame<T> {
    return {
      id: uid('fl'),
      timeline: timelineName,
      requestIndex,
      version: 0,
      value,
      valueType: inferValueType(value),
      frameType: 'tween',
      sourceType: 'tween',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'settled',
    };
  }

  // ── 动态提示词编译与求值 ─────────────────────────────────────────────────

  /**
   * 变量正则：匹配 {{ timeline[timepoint].path.to.prop }}
   *
   * 组成部分：
   * - timeline: 时间轴名（必须）
   * - timepoint: 可选的 [current], [-1], [first] 等
   * - path: 可选的 .prop1.prop2 或 [0].prop
   */
  private static readonly VARIABLE_REGEX =
    /\{\{\s*([\w-]+)(?:\[([^\]]+)\])?((?:\.[\w-]+|\[\d+\])*)\s*\}\}/g;

  /**
   * 容器选择指令正则：匹配 {% select "tag" sort="..." limit=N threshold=N %}
   */
  private static readonly SELECT_REGEX =
    /\{%\s*select\s+"([^"]+)"((?:\s+\w+(?:=(?:"[^"]*"|\d+(?:\.\d+)?))?)*)\s*%\}/g;

  /**
   * 编译动态提示词字符串为 AST。
   */
  compilePrompt(timelineName: string, raw: string): CompiledPrompt {
    const variables: PromptVariable[] = [];
    const selects: ContainerSelectDirective[] = [];
    const depSet = new Set<string>();

    // 解析变量
    let match: RegExpExecArray | null;
    const varRegex = new RegExp(TimelineStore.VARIABLE_REGEX.source, 'g');
    while ((match = varRegex.exec(raw)) !== null) {
      const [fullMatch, timeline, timepointStr, pathStr] = match;
      const variable: PromptVariable = {
        raw: fullMatch,
        timeline,
      };

      // 解析时间点修饰符
      if (timepointStr) {
        variable.timepoint = this.parseTimepointModifier(timepointStr);
      }

      // 解析属性路径
      if (pathStr) {
        variable.path = this.parsePath(pathStr);
      }

      variables.push(variable);
      depSet.add(timeline);
    }

    // 解析容器选择指令
    const selRegex = new RegExp(TimelineStore.SELECT_REGEX.source, 'g');
    while ((match = selRegex.exec(raw)) !== null) {
      const [fullMatch, tag, attrsStr] = match;
      const directive: ContainerSelectDirective = {
        raw: fullMatch,
        tag,
      };

      // 解析属性
      if (attrsStr) {
        const sortMatch = attrsStr.match(/sort="([^"]*)"/);
        const limitMatch = attrsStr.match(/limit=(\d+)/);
        const thresholdMatch = attrsStr.match(/threshold=(\d+(?:\.\d+)?)/);
        if (sortMatch) directive.sort = sortMatch[1];
        if (limitMatch) directive.limit = parseInt(limitMatch[1], 10);
        if (thresholdMatch) directive.threshold = parseFloat(thresholdMatch[1]);
      }

      selects.push(directive);
    }

    return {
      raw,
      variables,
      selects,
      dependencies: [...depSet],
    };
  }

  /**
   * 对动态提示词执行惰性求值：先解析容器选择，再替换变量。
   */
  evaluatePrompt(compiled: CompiledPrompt, requestIndex: number): string {
    let result = compiled.raw;

    // Step 1: {% select %} 容器求值
    for (const directive of compiled.selects) {
      const fragmentContent = this.evaluateSelect(directive, requestIndex);
      result = result.replace(directive.raw, fragmentContent);
    }

    // Step 2: {{ }} 变量求值（包括容器注入的片段中的变量）
    // 重新扫描，因为容器注入的片段可能带有新的 {{ }} 变量
    result = result.replace(
      TimelineStore.VARIABLE_REGEX,
      (_fullMatch, timeline: string, timepointStr: string | undefined, pathStr: string | undefined) => {
        return this.evaluateVariable(timeline, timepointStr, pathStr, requestIndex);
      }
    );

    return result;
  }

  /**
   * 求值单个变量引用。
   */
  private evaluateVariable(
    timelineName: string,
    timepointStr: string | undefined,
    pathStr: string | undefined,
    requestIndex: number
  ): string {
    // 确定目标时间点
    let targetIndex = requestIndex;
    if (timepointStr) {
      const tp = this.parseTimepointModifier(timepointStr);
      if (typeof tp === 'number') {
        targetIndex = tp;
      } else if (typeof tp === 'string') {
        // 相对时间点关键字
        switch (tp) {
          case 'current':
          case 'latest':
            targetIndex = requestIndex;
            break;
          case 'prev':
            targetIndex = requestIndex - 1;
            break;
          case 'first': {
            // 找到最早的帧
            const stored = this.timelines.get(timelineName);
            if (stored && stored.frames.size > 0) {
              targetIndex = Math.min(...stored.frames.keys());
            }
            break;
          }
          default:
            targetIndex = requestIndex;
        }
      } else if (typeof tp === 'object' && 'offset' in tp) {
        targetIndex = requestIndex + tp.offset;
      }
    }

    // 读取目标时间轴的值（递归支持：模板可以引用另一个模板时间轴）
    if (!this.timelines.has(timelineName)) {
      return '';
    }
    const frame = this.readFrame(timelineName, targetIndex);
    if (!frame || frame.value === null || frame.value === undefined) {
      return '';
    }

    // 如果有属性路径，深入取值
    let value: unknown = frame.value;
    if (pathStr) {
      const path = this.parsePath(pathStr);
      value = this.getByPath(value, path);
    }

    return value !== null && value !== undefined ? String(value) : '';
  }

  /**
   * 求值容器选择指令：从 fragment 注册表中筛选、排序、截断。
   */
  private evaluateSelect(directive: ContainerSelectDirective, requestIndex: number): string {
    if (!this.fragmentRegistry) return '';

    const readFn: ReadFn = ((refOrName: any, at?: any) => {
      const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
      return this.readFrame(name, at !== undefined ? at : requestIndex);
    }) as ReadFn;

    const fragmentCtx: PromptFragmentContext = { read: readFn };

    let fragments = [...this.fragmentRegistry.values()];

    // 按标签筛选
    fragments = fragments.filter((f) => {
      const tags = Array.isArray(f.tags) ? f.tags : Object.keys(f.tags);
      return tags.includes(directive.tag);
    });

    // 动态启用条件
    fragments = fragments.filter((f) => {
      if (!f.enabled) return true;
      return f.enabled(fragmentCtx);
    });

    // 排序
    if (directive.sort) {
      const [sortBy, sortOrder] = directive.sort.split(':');
      const desc = sortOrder === 'desc';
      fragments.sort((a, b) => {
        let va: number;
        let vb: number;
        if (sortBy === 'priority') {
          va = a.priority ?? 0;
          vb = b.priority ?? 0;
        } else if (sortBy === 'weight') {
          va = this.getFragmentWeight(a, directive.tag);
          vb = this.getFragmentWeight(b, directive.tag);
        } else {
          return 0;
        }
        return desc ? vb - va : va - vb;
      });
    }

    // 权重阈值过滤
    if (directive.threshold !== undefined) {
      fragments = fragments.filter(
        (f) => this.getFragmentWeight(f, directive.tag) >= directive.threshold!
      );
    }

    // 截断
    if (directive.limit !== undefined) {
      fragments = fragments.slice(0, directive.limit);
    }

    // 拼合片段内容
    return fragments.map((f) => f.content).join('\n');
  }

  /**
   * 解析 fragment 的指定标签权重。
   */
  private getFragmentWeight(fragment: PromptFragment, tag: string): number {
    if (Array.isArray(fragment.tags)) {
      return fragment.tags.includes(tag) ? 1.0 : 0;
    }
    return fragment.tags[tag] ?? 0;
  }

  /**
   * 从 fragment 注册表中解析 fragment id 对应的动态提示词。
   */
  private resolveFragmentPrompt(fragmentId: string): CompiledPrompt | null {
    if (!this.fragmentRegistry) return null;
    const fragment = this.fragmentRegistry.get(fragmentId);
    if (!fragment) return null;
    return this.compilePrompt(`fragment:${fragmentId}`, fragment.content);
  }

  /**
   * 解析时间点修饰符字符串。
   */
  private parseTimepointModifier(str: string): import('./types.js').Timepoint {
    // 数字（包含负数）
    const num = parseInt(str, 10);
    if (!isNaN(num)) {
      if (num < 0) return { offset: num };
      return num;
    }
    // 相对关键字
    if (['current', 'latest', 'next', 'prev', 'first'].includes(str)) {
      return str as import('./types.js').RelativeTimepoint;
    }
    return 'current';
  }

  /**
   * 解析属性路径字符串 ".a.b[0].c" → ['a', 'b', '0', 'c']
   */
  private parsePath(pathStr: string): string[] {
    const parts: string[] = [];
    const regex = /\.?([\w-]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(pathStr)) !== null) {
      parts.push(m[1] ?? m[2]);
    }
    return parts;
  }

  /**
   * 安全深入取值（类似 lodash.get）。
   */
  private getByPath(value: unknown, path: string[]): unknown {
    let current: unknown = value;
    for (const key of path) {
      if (current === null || current === undefined) return undefined;
      if (typeof current === 'object') {
        current = (current as Record<string, unknown>)[key];
      } else {
        return undefined;
      }
    }
    return current;
  }

}
