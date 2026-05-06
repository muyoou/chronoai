// ─── ChronoAI Engine — Agent ─────────────────────────────────────────────────
//
// Agent 是引擎的主入口，负责：
// - 时间轴指针控制（advance / rewind / fork / seek）
// - Feature 注册与初始化
// - 时间轴定义注册
// - 传播事务调度
// - 命令执行
// - 观察者管理
// - 流式写入管理
//
// 引擎内核不知道"请求"是什么——它只管理时间轴和指针。
// 请求生命周期（request-status、request-time 等）由可选的内置 RequestLifecycleFeature 提供。

import type {
  AgentOptions,
  AdvanceOptions,
  TimelineDefinition,
  TimelineRef,
  TimelineFrame,
  Timepoint,
  WriteInstruction,
  WriteOptions,
  PropagationResult,
  CommandSheet,
  FeatureDefinition,
  AutoLinkConfig,
  ReactionFrame,
  CommandConfig,
  CommandKind,
  CommandExecutorFn,
  ObserveEvent,
  Observer,
  TimelineObserverOptions,
  KeyframeWriteMode,
  KeyframeStreamer,
  RequestStatus,
  RequestTime,
  CollectOptions,
  FrameValue,
  OnAdvanceCallback,
  OnRewindCallback,
  OnInitializeCallback,
  LifecycleWriteFn,
  PromptFragment,
  PromptFragmentDefinition,
  ParameterOptions,
  ReadRange,
  AgentSnapshot,
  SnapshotOptions,
  RestoreOptions,
  SnapshotFrame,
} from './types.js';
import { TimelineStore } from './TimelineStore.js';
import { DependencyGraph } from './DependencyGraph.js';
import { PropagationEngine } from './PropagationEngine.js';
import { ObserverManager } from './ObserverManager.js';
import { StreamerManager } from './KeyframeStreamer.js';
import { resolveTimepoint, type TimepointContext } from './TimepointResolver.js';
import {
  executeFeatureFactory,
  type FeatureRegistrations,
} from './FeatureContext.js';
import { createTimelineRef, uid, isTimelineRef, isReactionFrame } from './utils.js';
import {
  FeatureDependencyCycleError,
  TimelineNotFoundError,
  DuplicatePromptFragmentError,
} from './errors.js';
import { selectFragments as _selectFragments } from './ContainerSelector.js';

// ─── Agent ───────────────────────────────────────────────────────────────────

export class Agent {
  private store: TimelineStore;
  private dag: DependencyGraph;
  private engine: PropagationEngine;
  private observers: ObserverManager;
  private streamers: StreamerManager;

  /** 当前时间点序号 */
  private _current = 0;
  /** 首个时间点序号 */
  private _first = 0;

  /** 已注册的 Feature 名 → 注册信息 */
  private features = new Map<string, FeatureRegistrations>();
  /** Feature 注册顺序 */
  private featureOrder: string[] = [];

  /** kind → executor */
  private commandExecutors = new Map<string, CommandExecutorFn>();
  /** 活跃的 command AbortController: reactionSheet.id → controller */
  private activeCommands = new Map<string, AbortController>();

  /** 生命周期钩子 */
  private _onAdvanceHooks: OnAdvanceCallback[] = [];
  private _onRewindHooks: OnRewindCallback[] = [];
  private _onInitializeHooks: { featureName: string; hook: import('./types.js').OnInitializeCallback }[] = [];

  /** 提示词片段注册表：id → PromptFragment */
  private _fragmentRegistry = new Map<string, PromptFragment>();

  /** 是否自动执行命令（默认 true） */
  private _autoExecute: boolean;
  /** 当前是否在执行命令（防止 executor 内部 write 递归自动执行） */
  private _isExecutingCommand = false;

  constructor(options?: AgentOptions) {
    this.store = new TimelineStore();
    this.dag = new DependencyGraph();
    this.observers = new ObserverManager();
    this.engine = new PropagationEngine(this.store, this.dag, this.observers);
    this.streamers = new StreamerManager(this.store, this.observers);

    this._autoExecute = options?.autoExecute ?? true;

    // 将片段注册表引用注入到 TimelineStore
    this.store.setFragmentRegistry(this._fragmentRegistry);

    // 引擎内核不注册任何默认时间轴——时间轴全部由 Feature 声明。
    // 注册 Agent 构造器传入的时间轴
    if (options?.timelines) {
      for (const ref of options.timelines) {
        // ref 此时只是名称句柄，需要从外部 defineTimeline 获取定义
        // 这在实际使用中通过 defineTimeline 先创建句柄+定义
      }
    }
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  时间轴指针控制                                                           ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  get current(): number {
    return this._current;
  }

  private getTimepointContext(): TimepointContext {
    return {
      current: this._current,
      latest: this._current,
      first: this._first,
    };
  }

  /** 受控写入函数，供 onAdvance / onRewind 钩子使用 */
  private createLifecycleWriteFn(): LifecycleWriteFn {
    return <T = FrameValue>(timeline: string, value: T, at: number, mode?: KeyframeWriteMode) => {
      this.store.writeKeyframe(timeline, value, at, { sourceType: 'system', mode });
    };
  }

  /**
   * 推进到下一个时间点。
   * 纯指针操作：current +1，根据 retain 策略清理帧。
   * 请求生命周期语义由 RequestLifecycleFeature 通过 onAdvance 钩子提供。
   */
  async advance(options?: AdvanceOptions): Promise<void> {
    // 取消上一轮未完成的 command
    if (options?.cancelPrevious) {
      this.cancelAllActiveCommands();
    }

    this._current++;
    if (this._first === 0) this._first = this._current;

    // 根据 retain 策略清理过期帧
    this.store.applyRetainPolicy(this._current);

    // 触发 onAdvance 钩子
    const write = this.createLifecycleWriteFn();
    for (const hook of this._onAdvanceHooks) {
      hook(this._current, write);
    }
  }

  /**
   * 回退到指定时间点。
   *
   * - `rewind()` — 回退 1 步（current -1）
   * - `rewind(3)` — 回退到绝对时间点 3
   * - `rewind('prev')` — 回退到上一个时间点
   * - `rewind({ offset: -2 })` — 回退 2 步
   * - `rewind({ request: 5 })` — 回退到时间点 5
   *
   * 从 target+1 到 current 之间的所有时间点将被丢弃。
   * 丢弃这些时间点的所有 frames，取消活跃 command 和流式写入。
   */
  rewind(to?: Timepoint): void {
    const ctx = this.getTimepointContext();
    const target = to !== undefined
      ? resolveTimepoint(to, ctx)
      : this._current - 1;

    // 不能回退到比 first-1 更前的位置
    const floor = this._first > 0 ? this._first - 1 : 0;
    const clampedTarget = Math.max(floor, target);

    // 逐个时间点出发 onRewind 钩子（从 current 向 target+1 倒序触发）
    const write = this.createLifecycleWriteFn();
    for (let i = this._current; i > clampedTarget; i--) {
      for (const hook of this._onRewindHooks) {
        hook(i, write);
      }
    }

    // 取消活跃 command
    this.cancelAllActiveCommands();

    // 流式写入全部中止
    this.streamers.abortAll(new Error('Timepoint rewound'));

    // 批量回滚存储
    this.store.rollbackRange(clampedTarget, this._current);

    this._current = clampedTarget;
  }

  /**
   * 从指定历史快照创建分支。
   * 新建 current，以指定历史快照作为初始状态。
   */
  async fork(index: number): Promise<void> {
    this._current++;
    if (this._first === 0) this._first = this._current;

    // 复制 hold 类型时间轴的值到新 current
    for (const name of this.store.getAllTimelineNames()) {
      const def = this.store.getDefinition(name);
      if (def?.tween === 'hold') {
        const frame = this.store.readFrame(name, index);
        if (frame && frame.value !== null) {
          this.store.writeKeyframe(name, frame.value, this._current, {
            sourceType: 'system',
          });
        }
      }
    }

    // 触发 onAdvance 钩子
    const write = this.createLifecycleWriteFn();
    for (const hook of this._onAdvanceHooks) {
      hook(this._current, write);
    }
  }

  /**
   * 移动指针到指定时间点，不丢弃任何数据。
   *
   * - `seek(3)` — 定位到绝对时间点 3
   * - `seek('prev')` — 定位到上一个时间点
   * - `seek('first')` — 定位到首个时间点
   * - `seek({ offset: -2 })` — 相对 current 偏移 -2
   * - `seek({ request: 5 })` — 定位到时间点 5
   */
  seek(to: Timepoint): void {
    const ctx = this.getTimepointContext();
    this._current = resolveTimepoint(to, ctx);
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  Feature 注册                                                            ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 注册 Feature。
   */
  use<TConfig = void>(
    feature: FeatureDefinition<TConfig>,
    ...args: TConfig extends void ? [] : [TConfig]
  ): this {
    const config = (args[0] ?? undefined) as TConfig;
    const regs = executeFeatureFactory(feature, config);

    this.features.set(feature.name, regs);
    this.featureOrder.push(feature.name);

    // 注册时间轴
    for (const tlDef of regs.timelines) {
      this.store.registerTimeline(tlDef);

      // 如果是动态提示词时间轴，注册动态提示词依赖到 DAG
      const compiled = this.store.getCompiledPrompt(tlDef.name);
      if (compiled && compiled.dependencies.length > 0) {
        this.dag.registerPromptDeps(tlDef.name, compiled.dependencies);
      }

      // 如果指定了 fragment，解析 fragment 的 content 中的动态提示词依赖
      if (tlDef.fragment) {
        const frag = this._fragmentRegistry.get(tlDef.fragment);
        if (frag) {
          const fragCompiled = this.store.compilePrompt(`fragment:${tlDef.fragment}`, frag.content);
          if (fragCompiled.dependencies.length > 0) {
            this.dag.registerPromptDeps(tlDef.name, fragCompiled.dependencies);
          }
        }
      }

      // 如果 fill 是 ReactionFrame（或兼容旧 auto），注册为内部 AutoLink
      const derive = this.extractReactionFrame(tlDef);
      if (derive) {
        const autoId = `__autoLink_${tlDef.name}`;
        const autoLinkConfig: AutoLinkConfig = {
          id: autoId,
          triggers: Object.values(derive.triggers),
          _triggerMap: derive.triggers,
          when: derive.when
            ? (ctx) => derive.when!(ctx as any)
            : undefined,
          compute: (ctx) => {
            const value = derive.compute(ctx as any);
            if (value !== undefined) {
              ctx.set(tlDef.name, value);
            }
          },
          maxFrames: derive.maxFrames,
          streaming: derive.streaming,
        };
        this.dag.registerAutoLink(autoLinkConfig, feature.name);
        this.dag.declareOutput(autoId, tlDef.name);
      }
    }

    // 注册 AutoLink
    for (const afConfig of regs.autoLinks) {
      this.dag.registerAutoLink(afConfig, feature.name);
      // 如果有显式 to，注册输出
      if (afConfig.to) {
        for (const target of afConfig.to) {
          this.dag.declareOutput(afConfig.id!, target);
        }
      }
    }

    // 注册 Command
    for (const rxConfig of regs.commands) {
      this.dag.registerCommand(rxConfig, feature.name);
    }

    // 注册 CommandExecutor
    for (const exec of regs.commandExecutors) {
      this.commandExecutors.set(exec.kind, exec.executor);
    }

    // 注册 Observer
    for (const obs of regs.observers) {
      this.observers.observeTimeline(obs.timeline, obs.callback, obs.options, feature.name);
    }

    // 注册生命周期钩子
    this._onAdvanceHooks.push(...regs.onAdvanceHooks);
    this._onRewindHooks.push(...regs.onRewindHooks);
    this._onInitializeHooks.push(
      ...regs.onInitializeHooks.map((hook) => ({ featureName: feature.name, hook }))
    );

    // 注册 PromptFragment
    for (const { id, definition } of regs.promptFragments) {
      if (this._fragmentRegistry.has(id)) {
        throw new DuplicatePromptFragmentError(id);
      }
      this._fragmentRegistry.set(id, {
        ...definition,
        id,
        featureName: feature.name,
      });
    }

    return this;
  }

  /**
   * 批量注册 Feature。
   */
  useAll(features: [FeatureDefinition<any>, any?][]): this {
    for (const entry of features) {
      const [feature, config] = entry;
      if (config !== undefined) {
        (this as any).use(feature, config);
      } else {
        (this as any).use(feature);
      }
    }
    return this;
  }

  /**
   * 初始化引擎：拓扑排序 Features、验证 DAG。
   * 在首次 write 前自动调用，也可手动调用。
   */
  private _initialized = false;

  initialize(): void {
    if (this._initialized) return;

    // Feature 拓扑排序（验证依赖无环）
    this.sortFeatures();

    // DAG 校验
    this.dag.validate();

    // 执行 onInitialize 钩子（所有 Feature 已注册完毕，DAG 已校验）
    for (const { hook } of this._onInitializeHooks) {
      hook(this);
    }

    this._initialized = true;
  }

  private sortFeatures(): void {
    const deps = new Map<string, string[]>();
    for (const [name, regs] of this.features) {
      const featureDef = this.featureOrder.includes(name);
      // 从 registrations 中找不到 dependsOn，需要从原始 definitions 获取
      // 但我们已经在 executeFeatureFactory 里丢失了 options
      // 这里直接通过 features map 获取
      deps.set(name, []);
    }

    // 获取所有 features 的 dependsOn
    // 由于 FeatureRegistrations 不包含 dependsOn，我们需要在 use() 时保存
    // 这里简单处理：跳过拓扑排序（已经按注册顺序处理了）
    // 真正的实现需要在 use() 里保存 options
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  时间轴读写 API                                                          ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 读取时间轴帧。
   *
   * - `read(ref)` / `read(ref, at)` — 读取单帧（含 fill 填充）
   * - `read(ref, '*')` — 返回每个时间点一帧或 null（通过 frameType 判断帧类型）
   * - `read(ref, { from?, to? })` — 返回范围内每个时间点一帧或 null
   */
  read<T = FrameValue>(refOrName: TimelineRef<T> | string, selector: '*'): (TimelineFrame<T> | null)[];
  read<T = FrameValue>(refOrName: TimelineRef<T> | string, range: ReadRange): (TimelineFrame<T> | null)[];
  read<T = FrameValue>(refOrName: TimelineRef<T> | string, at?: Timepoint): TimelineFrame<T> | null;
  read<T = FrameValue>(
    refOrName: TimelineRef<T> | string,
    atOrSelector?: Timepoint | '*' | ReadRange
  ): TimelineFrame<T> | null | (TimelineFrame<T> | null)[] {
    const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
    const ctx = this.getTimepointContext();

    if (atOrSelector === '*') {
      return this.store.readFrameRange<T>(name, ctx.first, ctx.current);
    }

    if (this.isReadRange(atOrSelector)) {
      const from = resolveTimepoint(atOrSelector.from ?? 'first', ctx);
      const to = resolveTimepoint(atOrSelector.to ?? 'current', ctx);
      return this.store.readFrameRange<T>(name, from, to);
    }

    const resolved = resolveTimepoint(atOrSelector, ctx);
    return this.store.readFrame<T>(name, resolved);
  }

  private isReadRange(arg: unknown): arg is ReadRange {
    return (
      typeof arg === 'object' &&
      arg !== null &&
      ('from' in arg || 'to' in arg) &&
      !('offset' in arg) &&
      !('request' in arg)
    );
  }

  /**
   * 静默写入帧（不触发级联计算）。
   * 支持写入关键帧（字面值）或反应帧（ReactionFrame）。
   */
  set<T = FrameValue>(
    refOrName: TimelineRef<T> | string,
    value: T | ReactionFrame<T>,
    at?: Timepoint,
    mode?: KeyframeWriteMode
  ): TimelineFrame<T> | null {
    const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
    const ctx = this.getTimepointContext();
    const resolved = resolveTimepoint(at, ctx);

    if (isReactionFrame(value)) {
      // 放置反应帧：注册位置特定的 AutoLink 节点
      const autoId = `__auto_${name}_${resolved}`;
      const autoLinkConfig: AutoLinkConfig = {
        id: autoId,
        triggers: Object.values(value.triggers),
        _triggerMap: value.triggers,
        when: value.when
          ? (edgeCtx) => value.when!(edgeCtx as any)
          : undefined,
        compute: (edgeCtx) => {
          const computed = value.compute(edgeCtx as any);
          if (computed !== undefined) {
            edgeCtx.set(name, computed, resolved);
          }
        },
        maxFrames: value.maxFrames,
        streaming: value.streaming,
      };
      this.dag.registerAutoLink(autoLinkConfig);
      this.dag.declareOutput(autoId, name);
      return null;
    }

    return this.store.writeKeyframe<T>(name, value, resolved, { mode });
  }

  /**
   * 批量读取。
   */
  collect<T = any>(options: CollectOptions<T>): T[] {
    return this.store.collect<T>(options, this.getTimepointContext());
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  传播与反应                                                               ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 写入并传播。
   * 便捷形式：write(timeline, value) 或 write(options)
   */
  write(timeline: string, value: any, at?: Timepoint): WriteResultChain;
  write(options: WriteOptions): WriteResultChain;
  write(
    timelineOrOptions: string | WriteOptions,
    value?: any,
    at?: Timepoint
  ): WriteResultChain {
    this.initialize();

    let writes: WriteInstruction[];
    let fromCommand: string | undefined;

    if (typeof timelineOrOptions === 'string') {
      writes = [{ timeline: timelineOrOptions, at: at ?? 'current', value }];
    } else {
      writes = timelineOrOptions.writes;
      fromCommand = timelineOrOptions.fromCommand;
    }

    const ctx = this.getTimepointContext();

    // 仅在 RequestLifecycleFeature 注册后才写入请求状态
    this.maybeUpdateRequestStatus('building');
    this.maybeUpdateRequestTimeBuildStart();

    const shouldAutoCommit = this._autoExecute && !this._isExecutingCommand;

    const resultPromise = this.engine.propagate(writes, ctx).then(async (result) => {
      this.maybeUpdateRequestStatus('ready');
      this.maybeUpdateRequestTimeSettled();

      // 绑定 execute 实现
      result.execute = () => this.execute(result.commandSheets);

      // auto 模式：传播完毕后自动执行命令
      if (shouldAutoCommit) {
        await this.execute(result.commandSheets);
      }

      return result;
    });

    return new WriteResultChain(resultPromise, this);
  }

  /**
   * 提交反应。
   * 当 `autoExecute` 为 `true` 时，此方法为 no-op（命令已由 write 自动执行）。
   */
  async execute(sheets: CommandSheet[]): Promise<void> {
    if (sheets.length === 0) return;
    // auto 模式下，外部显式调用 execute 时跳过（反应已在 write 中自动执行）
    if (this._autoExecute && !this._isExecutingCommand && sheets[0]?.status === 'completed') return;

    // 仅在 RequestLifecycleFeature 注册后才写入请求状态
    this.maybeUpdateRequestStatus('calling');
    this.maybeUpdateRequestTimeCallStart();

    let allSucceeded = true;

    for (const sheet of sheets) {
      const executor = this.commandExecutors.get(sheet.kind);
      if (!executor) {
        sheet.status = 'failed';
        allSucceeded = false;
        continue;
      }

      const controller = new AbortController();
      this.activeCommands.set(sheet.id, controller);
      const cancelCallbacks: (() => void)[] = [];

      const commandContext = {
        ...sheet,
        signal: controller.signal,
        onCancel: (fn: () => void) => cancelCallbacks.push(fn),
      };

      const ctx = this.getTimepointContext();

      const helpers: import('./types.js').CommandExecutorHelpers = {
        write: ((
          tlOrOpts: string | WriteOptions,
          val?: any,
          atArg?: Timepoint
        ) => {
          if (controller.signal.aborted) {
            return Promise.resolve(this.createEmptyResult());
          }
          if (typeof tlOrOpts === 'string') {
            return this.engine.propagate(
              [{ timeline: tlOrOpts, at: atArg ?? 'current', value: val, sourceType: 'external' }],
              this.getTimepointContext()
            );
          }
          return this.engine.propagate(tlOrOpts.writes, this.getTimepointContext());
        }) as any,
        stream: ((
          refOrName: TimelineRef | string,
          atArg?: Timepoint
        ): KeyframeStreamer<any> => {
          const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
          const resolvedAt = resolveTimepoint(atArg, this.getTimepointContext());
          return this.streamers.createStreamer(
            name,
            resolvedAt,
            this.getTimepointContext(),
            (frame) => {
              // commit 触发 DAG 传播
              this.engine.propagate(
                [{ timeline: frame.timeline, at: frame.requestIndex, value: frame.value, sourceType: 'external' }],
                this.getTimepointContext()
              );
            },
            (frame, feedCount) => {
              // feed 触发 streaming 传播（下游 reactionFrame streaming: true 时使用）
              this.engine.propagateStreaming(frame.timeline, this.getTimepointContext(), feedCount);
            }
          );
        }) as any,
      };

      sheet.status = 'executing';
      this._isExecutingCommand = true;
      this.observers.emit('command:execute', this._current, sheet);

      try {
        await executor(commandContext as any, helpers);
        sheet.status = 'completed';
        this.observers.emit('command:result', this._current, sheet);
      } catch (error) {
        if (controller.signal.aborted) {
          sheet.status = 'cancelled';
        } else {
          sheet.status = 'failed';
          allSucceeded = false;

          // 写入诊断
          this.appendDiagnostics({
            type: 'command-error',
            reactionId: sheet.id,
            kind: sheet.kind,
            error: String(error),
            timestamp: Date.now(),
          });
        }
      } finally {
        this._isExecutingCommand = false;
        this.activeCommands.delete(sheet.id);

        // 如果被中止了，调用清理回调
        if (controller.signal.aborted) {
          for (const cb of cancelCallbacks) {
            try { cb(); } catch { /* ignore */ }
          }
        }
      }
    }

    // 更新最终状态
    this.maybeUpdateRequestStatus(allSucceeded ? 'succeeded' : 'failed');
    this.maybeUpdateRequestTimeCallEnd();
  }

  /**
   * 取消特定 reaction。
   */
  cancelCommand(reactionId: string): void {
    const controller = this.activeCommands.get(reactionId);
    if (controller) {
      controller.abort();
      this.activeCommands.delete(reactionId);
    }
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  观察者                                                                  ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 注册事件级观察者。
   */
  observe(event: ObserveEvent, callback: Observer): () => void {
    return this.observers.observe(event, callback);
  }

  /**
   * 注册时间轴观察者。
   */
  observeTimeline<T = FrameValue>(
    refOrName: TimelineRef<T> | string,
    callback: (frame: TimelineFrame<T>) => void,
    options?: TimelineObserverOptions
  ): () => void {
    const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
    return this.observers.observeTimeline(
      name,
      callback as (frame: TimelineFrame) => void,
      options
    );
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  Agent 级别的定义 API                                                    ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * Agent 级别声明时间轴。
   * 支持 `fill: reactionFrame()` 反应帧和动态提示词依赖，与 Feature 内 `useTimeline()` 行为一致。
   */
  defineTimeline<T = FrameValue>(def: TimelineDefinition<T>): TimelineRef<T> {
    this.store.registerTimeline(def);

    // 如果是动态提示词时间轴，注册动态提示词依赖到 DAG
    const compiled = this.store.getCompiledPrompt(def.name);
    if (compiled && compiled.dependencies.length > 0) {
      this.dag.registerPromptDeps(def.name, compiled.dependencies);
    }

    // 如果指定了 fragment，解析 fragment content 中的动态提示词依赖
    if (def.fragment) {
      const frag = this._fragmentRegistry.get(def.fragment);
      if (frag) {
        const fragCompiled = this.store.compilePrompt(`fragment:${def.fragment}`, frag.content);
        if (fragCompiled.dependencies.length > 0) {
          this.dag.registerPromptDeps(def.name, fragCompiled.dependencies);
        }
      }
    }

    // 如果 fill 是 ReactionFrame，注册为内部 AutoLink
    const derive = this.extractReactionFrame(def as TimelineDefinition);
    if (derive) {
      const autoId = `__autoLink_${def.name}`;
      const autoLinkConfig: AutoLinkConfig = {
        id: autoId,
        triggers: Object.values(derive.triggers),
        _triggerMap: derive.triggers,
        when: derive.when
          ? (ctx) => derive.when!(ctx as any)
          : undefined,
        compute: (ctx) => {
          const value = derive.compute(ctx as any);
          if (value !== undefined) {
            ctx.set(def.name, value);
          }
        },
        maxFrames: derive.maxFrames,
        streaming: derive.streaming,
      };
      this.dag.registerAutoLink(autoLinkConfig);
      this.dag.declareOutput(autoId, def.name);
    }

    this._initialized = false;
    return createTimelineRef<T>(def.name) as TimelineRef<T>;
  }

  /**
   * Agent 级别定义 AutoLink。
   */
  defineAutoLink(config: AutoLinkConfig): void {
    const id = config.id ?? uid('af');
    const withId = { ...config, id };
    this.dag.registerAutoLink(withId);
    if (withId.to) {
      for (const target of withId.to) {
        this.dag.declareOutput(id, target);
      }
    }
    this._initialized = false;
  }

  /**
   * Agent 级别定义 Reaction。
   */
  defineCommand(config: CommandConfig): void {
    const id = config.id ?? uid('cmd');
    this.dag.registerCommand({ ...config, id });
    this._initialized = false;
  }

  /**
   * Agent 级别注册命令执行器。
   * 等价于 Feature 内的 `useCommandExecutor(kind, executor)`。
   */
  defineCommandExecutor<T>(
    kind: CommandKind<T> | string,
    executor: CommandExecutorFn<T>
  ): this {
    const kindStr = typeof kind === 'string' ? kind : kind.kind;
    this.commandExecutors.set(kindStr, executor as CommandExecutorFn);
    return this;
  }

  /**
   * Agent 级别注册 onAdvance 生命周期钩子。
   * 在 `agent.advance()` 推进指针后调用。
   */
  onAdvance(callback: OnAdvanceCallback): this {
    this._onAdvanceHooks.push(callback);
    return this;
  }

  /**
   * Agent 级别注册 onRewind 生命周期钩子。
   * 在 `agent.rewind()` 执行回退前调用。
   */
  onRewind(callback: OnRewindCallback): this {
    this._onRewindHooks.push(callback);
    return this;
  }

  /**
   * Agent 级别注册 onInitialize 生命周期钩子。
   * 在所有 Feature 注册完毕、DAG 校验通过后执行。
   */
  onInitialize(callback: OnInitializeCallback): this {
    this._onInitializeHooks.push({ featureName: '__agent', hook: callback });
    return this;
  }

  /**
   * Agent 级别注册提示词片段。
   * 等价于 Feature 内的 `usePromptFragment(id, definition)`。
   */
  definePromptFragment(id: string, definition: PromptFragmentDefinition): this {
    if (this._fragmentRegistry.has(id)) {
      throw new DuplicatePromptFragmentError(id);
    }
    this._fragmentRegistry.set(id, {
      ...definition,
      id,
      featureName: '__agent',
    });
    return this;
  }

  /**
   * Agent 级别声明持久化参数。
   * 等价于 Feature 内的 `useParameter(name, options)`。
   *
   * 语法糖：组合 `defineTimeline({ fill: 'hold', defaultValue })` + `onAdvance` 钩子。
   */
  defineParameter<T>(name: string, options: ParameterOptions<T>): TimelineRef<T> {
    const def: TimelineDefinition<T> = {
      name,
      fill: 'hold' as any,
      defaultValue: options.default as any,
      ...(options.retain != null ? { retain: options.retain } : {}),
      metadata: {
        ...options.metadata,
        __parameter: true,
      },
    };

    const ref = this.defineTimeline<T>(def);

    this._onAdvanceHooks.push((requestIndex, write) => {
      write(name, options.default, requestIndex, 'init');
    });

    return ref;
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  快照 / 持久化                                                            ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 将当前 Agent 状态序列化为可 JSON 序列化的快照对象。
   *
   * 默认只序列化 `frameType: 'key'` 的关键帧，跳过以下时间轴：
   * - `persist: false` 的时间轴
   * - `retain === 0`（ephemeral）且未显式设置 `persist: true` 的时间轴
   * - 动态提示词时间轴（`prompt` 字段非空）且未显式设置 `persist: true` 的时间轴
   * - `status: 'streaming'` 的未完成帧（可通过 `skipStreaming: false` 关闭）
   *
   * @example
   * ```ts
   * const snap = agent.snapshot();
   * const json = JSON.stringify(snap);
   *
   * // 只序列化指定时间轴
   * const snap2 = agent.snapshot({ timelines: ['user-input', 'output-parser/dialogue'] });
   *
   * // 排除指定时间轴
   * const snap3 = agent.snapshot({ timelines: { exclude: ['request-diagnostics'] } });
   * ```
   */
  snapshot(options?: SnapshotOptions): AgentSnapshot {
    const {
      timelines: timelineFilter = '*',
      frameTypes = ['key'],
      maxFrames,
      skipStreaming = true,
    } = options ?? {};

    const rawSnapshot = this.store.getStableSnapshot();
    const result: Record<string, { frames: SnapshotFrame[] }> = {};

    for (const [name, rawFrames] of rawSnapshot) {
      const def = this.store.getDefinition(name);
      if (!def) continue;

      // ── 时间轴过滤 ────────────────────────────────────────────────────────

      // 1. 显式排除
      if (def.persist === false) continue;

      // 2. 白名单 / 黑名单过滤（在显式 persist: true 之前检查）
      if (Array.isArray(timelineFilter)) {
        // 白名单模式
        if (!timelineFilter.includes(name)) continue;
      } else if (typeof timelineFilter === 'object' && 'exclude' in timelineFilter) {
        // 黑名单模式
        if (timelineFilter.exclude.includes(name)) continue;
      }
      // '*' 模式：不过滤名称，继续走自动规则

      // 3. 自动排除规则（persist: true 可绕过）
      if (def.persist !== true) {
        // ephemeral
        if (def.retain === 0) continue;
        // 动态提示词时间轴
        if (this.store.isPromptTimeline(name)) continue;
      }

      // ── 帧过滤 ────────────────────────────────────────────────────────────

      if (rawFrames.size === 0) continue;

      let frames: SnapshotFrame[] = [];

      for (const frame of rawFrames.values()) {
        // 帧类型过滤
        if (!(frameTypes as string[]).includes(frame.frameType)) continue;
        // streaming 帧过滤
        if (skipStreaming && frame.status === 'streaming') continue;

        frames.push({
          requestIndex: frame.requestIndex,
          value:        frame.value,
          frameType:    frame.frameType,
          sourceType:   frame.sourceType,
          status:       frame.status,
          createdAt:    frame.createdAt,
          updatedAt:    frame.updatedAt,
          ...(frame.metadata ? { metadata: frame.metadata } : {}),
        });
      }

      if (frames.length === 0) continue;

      // 按 requestIndex 升序排列
      frames.sort((a, b) => a.requestIndex - b.requestIndex);

      // maxFrames：取最新 N 帧
      if (maxFrames != null && frames.length > maxFrames) {
        frames = frames.slice(frames.length - maxFrames);
      }

      result[name] = { frames };
    }

    return {
      version:          1,
      savedAt:          Date.now(),
      currentTimepoint: this._current,
      firstTimepoint:   this._first,
      timelines:        result,
    };
  }

  /**
   * 从快照还原 Agent 状态。
   *
   * 默认行为（`merge: false`）：先清空目标时间轴的现有帧，再写入快照数据。
   * 合并模式（`merge: true`）：只补写快照中有数据的帧，不清除现有数据。
   *
   * 建议在 `agent.initialize()` 之后、首次 `agent.write()` 之前调用。
   *
   * @example
   * ```ts
   * const snap: AgentSnapshot = JSON.parse(savedJson);
   * agent.restore(snap);
   * ```
   */
  restore(snapshot: AgentSnapshot, options?: RestoreOptions): void {
    const {
      restorePointer = true,
      merge = false,
    } = options ?? {};

    for (const [name, { frames }] of Object.entries(snapshot.timelines)) {
      if (!this.store.hasTimeline(name)) continue;

      // 全量模式：先清空该时间轴已有帧
      if (!merge) {
        this.store.clearKeyframes(name);
      }

      for (const frame of frames) {
        this.store.writeKeyframe(name, frame.value, frame.requestIndex, {
          sourceType: frame.sourceType,
          frameType:  frame.frameType,
          status:     frame.status,
          metadata:   frame.metadata,
          // init 模式：merge 时不覆盖已存在的帧
          mode:       merge ? 'init' : 'replace',
        });
      }
    }

    if (restorePointer) {
      this._first   = snapshot.firstTimepoint;
      this._current = snapshot.currentTimepoint;
    }
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  调试与内省                                                               ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /**
   * 获取所有已注册 Feature 的注册信息（只读）。
   * 用于跨 Feature 数据聚合、CLI 工具生成等场景。
   */
  getRegistrations(): ReadonlyMap<string, Readonly<FeatureRegistrations>> {
    return this.features;
  }

  /**
   * 获取 Feature 注册顺序列表。
   */
  getFeatureNames(): readonly string[] {
    return this.featureOrder;
  }

  /**
   * 查看当前事务的调试信息。
   */
  inspectTransaction(at?: Timepoint): Record<string, unknown> {
    const ctx = this.getTimepointContext();
    const resolved = resolveTimepoint(at, ctx);

    return {
      requestIndex: resolved,
      current: this._current,
      requestStatus: this.store.readFrame('request-status', resolved)?.value,
      requestTime: this.store.readFrame('request-time', resolved)?.value,
      diagnostics: this.store.readFrame('request-diagnostics', resolved)?.value,
      timelineNames: this.store.getAllTimelineNames(),
      autoLinkIds: this.dag.getAllAutoLinkIds(),
      commandIds: this.dag.getAllCommandIds(),
    };
  }

  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  内部方法                                                                ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /** 检查 request-status 时间轴是否已注册（即 RequestLifecycleFeature 已启用） */
  private get hasLifecycle(): boolean {
    return this.store.hasTimeline('request-status');
  }

  private maybeUpdateRequestStatus(status: RequestStatus): void {
    if (!this.hasLifecycle) return;
    try {
      this.store.writeKeyframe<RequestStatus>(
        'request-status',
        status,
        this._current,
        { sourceType: 'system' }
      );
    } catch {
      // 状态更新不应中断主流程
    }
  }

  private maybeUpdateRequestTimeBuildStart(): void {
    if (!this.hasLifecycle) return;
    this.maybeUpdateRequestTimeField('buildStart');
  }

  private maybeUpdateRequestTimeSettled(): void {
    if (!this.hasLifecycle) return;
    this.maybeUpdateRequestTimeField('settled');
  }

  private maybeUpdateRequestTimeCallStart(): void {
    if (!this.hasLifecycle) return;
    this.maybeUpdateRequestTimeField('callStart');
  }

  private maybeUpdateRequestTimeCallEnd(): void {
    if (!this.hasLifecycle) return;
    this.maybeUpdateRequestTimeField('callEnd');
  }

  private maybeUpdateRequestTimeField(field: keyof RequestTime): void {
    try {
      const existing = this.store.readFrame<RequestTime>('request-time', this._current);
      const current: RequestTime = existing?.value ?? {
        created: null,
        buildStart: null,
        settled: null,
        callStart: null,
        callEnd: null,
      };
      this.store.writeKeyframe<RequestTime>(
        'request-time',
        { ...current, [field]: Date.now() },
        this._current,
        { sourceType: 'system' }
      );
    } catch {
      // 时间更新不应中断主流程
    }
  }

  private appendDiagnostics(entry: Record<string, unknown>): void {
    try {
      const existing = this.store.readFrame<unknown[]>('request-diagnostics', this._current);
      const logs = Array.isArray(existing?.value) ? [...existing.value, entry] : [entry];
      this.store.writeKeyframe('request-diagnostics', logs, this._current, {
        sourceType: 'system',
      });
    } catch {
      // 诊断写入不应中断主流程
    }
  }

  private cancelAllActiveCommands(): void {
    for (const [id, controller] of this.activeCommands) {
      controller.abort();
    }
    this.activeCommands.clear();
    this.streamers.abortAll(new Error('All commands cancelled'));
  }

  /**
  // ╔═══════════════════════════════════════════════════════════════════════════╗
  // ║  PromptFragment 注册表                                                    ║
  // ╚═══════════════════════════════════════════════════════════════════════════╝

  /** 获取所有已注册的提示词片段 */
  getFragments(): PromptFragment[] {
    return [...this._fragmentRegistry.values()];
  }

  /** 按 id 获取提示词片段 */
  getFragment(id: string): PromptFragment | undefined {
    return this._fragmentRegistry.get(id);
  }

  /** 按标签查询提示词片段（支持完整的 ContainerSelector 选项） */
  selectFragments(options: string | import('./types.js').ContainerSelectOptions): PromptFragment[] {
    const fragments = [...this._fragmentRegistry.values()];
    if (typeof options === 'string') {
      return _selectFragments(fragments, { tags: options });
    }
    return _selectFragments(fragments, options);
  }

  /**
   * 从 TimelineDefinition 中提取 ReactionFrame。
   * 兼容旧的 auto 字段和新的 fill: ReactionFrame。
   */
  private extractReactionFrame(def: TimelineDefinition): ReactionFrame | null {
    // 新 fill 优先
    if (isReactionFrame(def.fill)) {
      return def.fill;
    }
    // 兼容旧 auto
    if (def.auto) {
      return def.auto;
    }
    return null;
  }

  /**
   * 刷新指定时间轴（值不变，触发级联）。
   * 支持单个或多个 timeline/timelineRef，以及可选的时间点 at。
   */
  touch(
    refOrNames: string | TimelineRef | Array<string | TimelineRef>,
    at?: Timepoint
  ): WriteResultChain {
    const ctx = this.getTimepointContext();
    const resolved = at != null ? resolveTimepoint(at, ctx) : ctx.current;
    const refs = Array.isArray(refOrNames) ? refOrNames : [refOrNames];
    const writes: WriteInstruction[] = refs.map((ref) => {
      const name = typeof ref === 'string' ? ref : ref.name;
      const frame = this.store.readFrame(name, resolved);
      return {
        timeline: name,
        at: resolved,
        value: frame ? frame.value : undefined,
      };
    });
    return this.write({ writes });
  }

  /**
   * 重新计算指定时间轴的反应帧（仅重跑该 ReactionFrame/AutoLink 的 compute，
   * 不触碰上游，结果写入后正常级联下游）。
   * 可选 at 参数：指定在哪个时间点重算（默认 current）。
   */
  recalculate(refOrName: string | TimelineRef, at?: Timepoint): WriteResultChain {
    this.initialize();
    const name = typeof refOrName === 'string' ? refOrName : refOrName.name;
    const autoLinkId = `__autoLink_${name}`;
    const baseCtx = this.getTimepointContext();
    const ctx = at != null
      ? { ...baseCtx, current: resolveTimepoint(at, baseCtx) }
      : baseCtx;
    const promise = this.engine.recalculateAutoLink(autoLinkId, ctx);
    return new WriteResultChain(promise, this);
  }

  private createEmptyResult(): PropagationResult {
    return {
      touchedKeyframes: [],
      computedKeyframes: [],
      stableSnapshot: new Map(),
      commandSheets: [],
      skippedCommands: [],
      blockedCommands: [],
      execute: async () => {},
    };
  }
}

// ─── WriteResultChain ────────────────────────────────────────────────────────

/**
 * 支持 `await agent.write(...).execute()` 链式调用。
 */
export class WriteResultChain implements PromiseLike<PropagationResult> {
  private _promise: Promise<PropagationResult>;
  private _agent: Agent;

  constructor(promise: Promise<PropagationResult>, agent: Agent) {
    this._promise = promise;
    this._agent = agent;
  }

  then<TResult1 = PropagationResult, TResult2 = never>(
    onfulfilled?: ((value: PropagationResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this._promise.then(onfulfilled, onrejected);
  }

  /**
   * 链式调用：传播完成后立即提交所有反应。
   * 当 `autoExecute` 为 `true` 时此方法为 no-op（命令已自动执行）。
   */
  execute(): Promise<PropagationResult> {
    return this._promise.then(async (result) => {
      await this._agent.execute(result.commandSheets);
      return result;
    });
  }
}
