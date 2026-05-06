// ─── ChronoAI Engine v4 — Core Type Definitions ─────────────────────────────

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  1. 基础值类型                                                            ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type FrameValue =
  | string
  | number
  | boolean
  | null
  | Record<string, unknown>
  | unknown[];

export type FrameValueType =
  | 'text'
  | 'number'
  | 'boolean'
  | 'object'
  | 'array'
  | 'messages';

export type FrameSourceType =
  | 'system'
  | 'feature'
  | 'user'
  | 'autoLinked'
  | 'auto'
  | 'external'
  | 'tween';

export type FrameStatus = 'settled' | 'streaming';

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  2. 时间点 (Timepoint)                                                    ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type RelativeTimepoint =
  | 'current'
  | 'latest'
  | 'next'
  | 'prev'
  | 'first';

export interface OffsetTimepoint {
  offset: number;
}

export interface RequestTimepoint {
  request: number;
}

/** 统一时间点类型：可为绝对序号、相对关键字或偏移量 */
export type Timepoint =
  | number
  | RelativeTimepoint
  | OffsetTimepoint
  | RequestTimepoint;

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  3. 帧 (Frame)                                                           ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type FrameType = 'key' | 'auto' | 'tween';

export interface TimelineFrame<T = FrameValue> {
  id: string;
  timeline: string;
  requestIndex: number;
  version: number;
  value: T;
  valueType: FrameValueType;
  frameType: FrameType;
  sourceType: FrameSourceType;
  createdAt: number;
  updatedAt: number;
  status: FrameStatus;
  metadata?: Record<string, unknown>;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  4. 时间轴定义 (Timeline Definition)                                       ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * 时间轴保留策略 — 以指针 advance 为寿命单位。
 *
 * - `0`     每次 advance 后清空（原 ephemeral）
 * - `1`     仅保留当前时间点（原 latest）
 * - `N`     保留最近 N 个时间点的帧（原 rolling: N）
 * - `'all'` 永久保留所有帧（原 full，默认值）
 */
export type TimelineRetain = number | 'all';

/** @deprecated Use TimelineRetain instead */
export type TimelineStorage = TimelineRetain;

export type TweenFunction<T> = (
  prev: { value: T; at: number } | null,
  next: { value: T; at: number } | null,
  at: number
) => T | null;

/** @deprecated Use TimelineFill instead */
export type TimelineTween<T = any> = TimelineFill<T>;

/**
 * 时间轴填充策略 — 当某时间点没有显式帧时，值从哪来。
 *
 * - `'none'`          空帧：返回 null（默认）
 * - `'hold'`          顺延：沿用上一个帧的值（等价于全填充）
 * - `TweenFunction`   补间：根据前后帧插值计算
 * - `ReactionFrame`   反应帧：从其他时间轴计算得出，参与 DAG 传播
 * - `LazyFrame`       惰性帧：读取时按需计算，不参与 DAG
 * - `IntervalFill`    间隔填充：每 interval 个时间点填充 count 个（默认 count=interval 即全填充）
 * - `CustomFill`      自定义填充：通过自定义函数指定填充策略，不参与 DAG
 *
 * 前三者读取时惰性求值，不参与 DAG；
 * ReactionFrame 在传播时主动计算，注册进 DAG，触发下游级联。
 * LazyFrame 在读取时惰性求值，拥有 compute 能力但不参与 DAG。
 */
export type TimelineFill<T = any> =
  | 'none'
  | 'hold'
  | TweenFunction<T>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | ReactionFrame<T, any>
  | LazyFrame<T>
  | IntervalFill<T>
  | CustomFill<T>;

/**
 * 反应帧 — 和关键帧同级的帧类型。
 * 从其他时间轴计算得出，参与 DAG。
 *
 * 放置方式：
 * - fill: reactionFrame       — 填充所有空位
 * - agent.set(ref, reactionFrame, at)  — 放置在特定位置
 *
 * compute 直接返回值，引擎负责写入。
 * 返回 undefined 则跳过写入。
 *
 * triggers 使用对象形式：`{ a: refA, b: refB }`，
 * compute 的 deps 参数会包含对应的预读取帧。
 */
export interface ReactionFrame<T = any, D extends Record<string, TriggerSelector> = Record<string, TriggerSelector>> {
  readonly __brand: 'ReactionFrame';
  /** 触发器映射：键名 → 时间轴引用 */
  triggers: D;
  compute: (context: AutoContext<NoInfer<D>>) => T | undefined;
  when?: (context: AutoContext<NoInfer<D>>) => boolean;
  /**
   * 反应帧存储上限。
   * 当该时间轴上的反应帧数量超过此值时，最早写入的反应帧会被自动淘汰（FIFO）。
   * 仅影响 frameType 为 'auto' 的帧，不影响手动写入的关键帧。
   * 省略时不限制数量（配合 retain 管理整体内存）。
   */
  maxFrames?: number;
  /**
   * 是否在上游处于流式写入（feed()）期间也参与计算。
   * - `false`（默认）：仅在 commit() 后触发（现有行为）
   * - `true`：每次 feed() 都触发 compute，结果写入目标时间轴的 streaming 帧
   * - `{ every: N }`：每 N 次 feed() 触发一次
   *
   * 注意：streaming 模式下 compute 必须是同步的，异步 compute 将被跳过。
   * 结果帧保持 status: 'streaming'，直到上游 commit() 后经过正常 DAG 传播转为 settled。
   */
  streaming?: boolean | { every: number };
}

/**
 * 从 TriggerSelector 中提取时间轴值类型。
 * 如果是 TimelineRef<T>，则推断出 T；否则回退为 any。
 */
type ExtractTriggerValue<S> = S extends TimelineRef<infer V> ? V : any;

/**
 * 将对象形式的 triggers 映射为 deps 类型：
 * `{ a: TimelineRef<string> }` → `{ a: TimelineFrame<string> | null }`
 */
type TriggerDeps<D> = {
  [K in keyof D]: TimelineFrame<ExtractTriggerValue<D[K]>> | null;
};

/** ReactionFrame.compute 的上下文，trigger key 直接展开为顶层属性 */
export type AutoContext<D = Record<string, TriggerSelector>> = {
  trigger: TriggerOrigin;
  triggers: TriggerOrigin[];
  read: ReadFn;
  collect: <T = any>(options: CollectOptions<T>) => T[];
} & TriggerDeps<D>;

/**
 * 惰性帧 — 读取时按需计算的填充策略。
 *
 * 与 ReactionFrame 不同：
 * - **不参与 DAG**，不注册 AutoLink
 * - **不写入帧**，返回合成帧（frameType: 'tween'）
 * - **不触发级联**，纯读取时求值
 * - **不需要 triggers**，每次读取时直接基于当前状态计算
 *
 * compute 必须是同步函数。返回 undefined 时视为无值（返回 null 帧）。
 */
export interface LazyFrame<T = any> {
  readonly __brand: 'LazyFrame';
  compute: (context: LazyContext) => T | undefined;
}

/** LazyFrame.compute 的上下文 */
export interface LazyContext {
  /** 当前读取的时间点 */
  at: number;
  /** 读取其他时间轴的值 */
  read: ReadFn;
  /** 范围收集 */
  collect: <T = any>(options: CollectOptions<T>) => T[];
}

/**
 * 间隔填充 — 在前一个关键帧之后，每 interval 个时间点中填充 count 个（顺延前一关键帧的值）。
 * count 默认等于 interval，即全填充（等价于 'hold'）。
 *
 * @example
 * ```ts
 * // 每 3 个时间点填充 1 个（填充 1，跳过 2，填充 1，跳过 2...）
 * fill: intervalFill({ interval: 3, count: 1 })
 * // 全填充（等价于 'hold'）
 * fill: intervalFill({ interval: 3 })
 * ```
 */
export interface IntervalFill<T = any> {
  readonly __brand: 'IntervalFill';
  /** 周期长度（>= 1）：每 interval 个时间点为一个周期 */
  interval: number;
  /** 每个周期内填充的帧数，默认等于 interval（全填充）。取值：1 <= count <= interval */
  count?: number;
}

/** CustomFill.compute 的上下文 */
export interface CustomFillContext<T = any> {
  /** 当前读取的时间点 */
  at: number;
  /** 前一个关键帧（或 null） */
  prev: { value: T; at: number } | null;
  /** 后一个关键帧（或 null） */
  next: { value: T; at: number } | null;
  /** 读取其他时间轴的值 */
  read: ReadFn;
  /** 范围收集 */
  collect: <V = any>(options: CollectOptions<V>) => V[];
}

/**
 * 自定义填充 — 通过自定义函数决定填充值。
 * 不参与 DAG，不写入帧，不触发级联。每次读取时惰性执行。
 *
 * @example
 * ```ts
 * fill: customFill<string>(({ prev, at }) => {
 *   if (!prev) return null;
 *   return `${prev.value} (t=${at})`;
 * })
 * ```
 */
export interface CustomFill<T = any> {
  readonly __brand: 'CustomFill';
  compute: (context: CustomFillContext<T>) => T | null;
}

/** @deprecated Use ReactionFrame instead */
export type TimelineAutoConfig<T = any> = ReactionFrame<T>;
/** @deprecated Use ReactionFrame instead */
export type AutoConfig<T = any> = ReactionFrame<T>;

export interface TimelineDefinition<T = FrameValue> {
  name: string;
  retain?: TimelineRetain;
  fill?: TimelineFill<T>;
  /** @deprecated Use fill instead */
  tween?: TimelineFill<T>;
  /** @deprecated Use fill with ReactionFrame instead */
  auto?: ReactionFrame<T>;
  schema?: unknown;
  allowFutureKeyframe?: boolean;
  defaultValue?: T;
  metadata?: Record<string, unknown>;

  /**
   * 持久化策略，控制此时间轴是否参与 `agent.snapshot()` 序列化。
   *
   * - `undefined`（默认）：由引擎自动判断：
   *   - `retain === 0`（ephemeral）→ 跳过
   *   - 动态提示词时间轴（`prompt` 字段非空）→ 跳过
   *   - 其余 → 序列化
   * - `false`：永不序列化（如包含敏感数据的时间轴）
   * - `true`：强制序列化（即使 retain === 0 或为提示词时间轴也保存）
   */
  persist?: boolean;

  /**
   * 动态提示词字符串 — 将此时间轴声明为动态提示词时间轴 (Prompt Timeline)。
   *
   * 动态提示词时间轴不存储真实帧，在 read() 时惰性求值。
   * 支持两种内联语法：
   * - `{{ timeline[timepoint].path }}` — 引用其他时间轴的值
   * - `{% select "tag" sort="priority:desc" limit=N %}` — 从 PromptFragment 注册表中聚合筛选
   *
   * 也可以通过 fragment 字段指定从 PromptFragment 注册表中取值。
   */
  prompt?: string;

  /**
   * 从 PromptFragment 注册表中按 id 取值赋给此时间轴。
   * 当指定此字段时，等效于将该片段的 content 作为动态提示词使用。
   */
  fragment?: string;
}

/** 类型安全的时间轴句柄 */
export interface TimelineRef<T = any> {
  readonly name: string;
  /** 内部标记，用于区分 TimelineRef 和普通字符串 */
  readonly __brand: 'TimelineRef';
}

// ── useParameter 选项 ────────────────────────────────────────────────────────

export interface ParameterOptions<T = any> {
  /** 默认值（advance 后若无帧则自动写入） */
  default: T;
  /** 保留策略（默认 'all'） */
  retain?: TimelineRetain;
  /** 附加元数据 */
  metadata?: Record<string, unknown>;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  5. 触发器 (Trigger)                                                      ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface TriggerOrigin {
  timeline: string;
  ref?: TimelineRef;
  at: number;
  offset(n: number): number;
}

export type TriggerSelector =
  | string
  | TimelineRef
  | { timeline: string | TimelineRef; at: Timepoint };

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  6. 边上下文 (EdgeContext) — GlobalReactionFrame 和 Reaction 共用              ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * 范围查询参数 — 返回 [from, to] 范围内每个时间点的帧。
 * 有帧返回帧（含 fill 求值），空位返回 null。
 * 省略 from 时从首个时间点开始，省略 to 时到当前时间点结束。
 */
export interface ReadRange {
  from?: Timepoint;
  to?: Timepoint;
}

export interface ReadFn {
  /** 读取单帧（含 fill 填充） */
  <T>(ref: TimelineRef<T>, at?: Timepoint): TimelineFrame<T> | null;
  <T = any>(timeline: string, at?: Timepoint): TimelineFrame<T> | null;
  /** 读取所有时间点：每个位置一帧或 null */
  <T>(ref: TimelineRef<T>, selector: '*'): (TimelineFrame<T> | null)[];
  <T = any>(timeline: string, selector: '*'): (TimelineFrame<T> | null)[];
  /** 范围查询：每个位置一帧或 null */
  <T>(ref: TimelineRef<T>, range: ReadRange): (TimelineFrame<T> | null)[];
  <T = any>(timeline: string, range: ReadRange): (TimelineFrame<T> | null)[];
}

export interface SetFn {
  <T>(ref: TimelineRef<T>, value: T, at?: Timepoint): void;
  <T = any>(timeline: string, value: T, at?: Timepoint): void;
}

export interface CollectOptions<T = any> {
  select: (string | TimelineRef)[];
  from?: Timepoint;
  to?: Timepoint;
  step?: number;
  at?: Timepoint[];
  map?: Partial<Record<string, (value: any, requestIndex: number) => T>>;
  /**
   * 跨轨道合并：当提供 merge 时，每个时间点输出一条记录，
   * values 包含该时间点所有 select 轨道的原始值（未写入的轨道不包含该 key）。
   * 返回 null / undefined 则跳过该时间点。
   */
  merge?: (values: Partial<Record<string, any>>, requestIndex: number) => T | null | undefined;
}

export interface EdgeContext {
  trigger: TriggerOrigin;
  triggers: TriggerOrigin[];
  read: ReadFn;
  collect: <T = any>(options: CollectOptions<T>) => T[];
  set: SetFn;
  [key: string]: unknown;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  7. AutoLink 配置 (AutoLinkConfig)                                          ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type PropagationFailurePolicy = 'abort' | 'skip-edge' | 'fallback';

export interface AutoLinkConfig {
  id?: string;
  triggers: TriggerSelector[];
  /** 内部使用：triggers 的键名→选择器映射，用于构建 deps */
  _triggerMap: Record<string, TriggerSelector>;
  from?: TriggerSelector[];
  to?: string[];
  when?: (context: EdgeContext) => boolean;
  compute: (context: EdgeContext) => void | Promise<void>;
  /** 反应帧存储上限（仅由 reactionFrame fill 内部设置） */
  maxFrames?: number;
  /**
   * 是否在上游流式写入（feed()）期间也触发 compute。
   * 由 ReactionFrame.streaming 透传。
   */
  streaming?: boolean | { every: number };
  priority?: number;
  deterministic?: boolean;
  allowFutureKeyframe?: boolean;
  asyncMode?: 'block' | 'detach';
  timeout?: number;
  failurePolicy?: PropagationFailurePolicy;
  fallback?: (context: EdgeContext, error: unknown) => void;
  onError?: (context: EdgeContext, error: unknown) => void;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  8. 命令 (Command)                                                       ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface CommandSheet<T = any> {
  readonly id: string;
  readonly kind: string;
  readonly payload: T;
  status: 'pending' | 'executing' | 'completed' | 'failed' | 'cancelled';
}

export interface CommandKind<T = any> {
  readonly kind: string;
  plan(payload: T): CommandSheet<T>;
}

export type CommandRunAt = 'after-settle' | 'after-commit' | 'background';

export interface CommandConfig {
  id?: string;
  /** 可选的相关性过滤器。省略时，每次状态收敛后都会评估此反应 */
  watch?: TriggerSelector[];
  runAt: CommandRunAt;
  when?: (context: EdgeContext) => boolean;
  plan: (
    context: EdgeContext
  ) => CommandSheet | CommandSheet[] | void | Promise<CommandSheet | CommandSheet[] | void>;
  priority?: number;
  dedupeKey?: (reaction: CommandSheet) => string;
  idempotent?: boolean;
}

export type CommandExecutorFn<T = any> = (
  reaction: CommandSheet<T> & {
    signal: AbortSignal;
    onCancel: (fn: () => void) => void;
  },
  helpers: CommandExecutorHelpers
) => Promise<void>;

export interface CommandExecutorHelpers {
  write: {
    (timeline: string, value: any, at?: Timepoint): Promise<PropagationResult>;
    (options: WriteOptions): Promise<PropagationResult>;
  };
  stream: {
    <T>(ref: TimelineRef<T>, at?: Timepoint): KeyframeStreamer<T>;
    <T = any>(timeline: string, at?: Timepoint): KeyframeStreamer<T>;
  };
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  9. 流式写入 (Streaming)                                                  ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface KeyframeStreamer<T> {
  feed(value: T): void;
  commit(value?: T): void;
  abort(error?: unknown): void;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  10. 传播事务 (Propagation)                                                ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface WriteInstruction {
  timeline: string;
  at: Timepoint;
  value: any;
  sourceType?: FrameSourceType;
  mode?: KeyframeWriteMode;
}

export type KeyframeWriteMode = 'replace' | 'init';

export interface WriteOptions {
  writes: WriteInstruction[];
  fromCommand?: string;
}

/** @deprecated Use WriteOptions instead */
export type PropagateOptions = WriteOptions;

export interface PropagationResult {
  touchedKeyframes: TimelineFrame[];
  computedKeyframes: TimelineFrame[];
  stableSnapshot: Map<string, Map<number, TimelineFrame>>;
  commandSheets: CommandSheet[];
  skippedCommands: CommandSheet[];
  blockedCommands: CommandSheet[];
  /** 链式调用：传播并立即提交所有反应 */
  execute: () => Promise<void>;
}

export interface TransactionSnapshot {
  version: number;
  baseline: Map<string, Map<number, number>>;
}

export interface PropagationConfig {
  conflictPolicy?: 'retry' | 'overwrite' | 'abort';
  maxConflictRetries?: number;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  11. 请求状态 (Request Status)                                            ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type RequestStatus =
  | 'planned'
  | 'building'
  | 'ready'
  | 'calling'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface RequestTime {
  created: number | null;
  buildStart: number | null;
  settled: number | null;
  callStart: number | null;
  callEnd: number | null;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  12. 事务观察者 (Observer)                                                 ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export type ObserveEvent =
  | 'keyframe:write'
  | 'edge:trigger'
  | 'edge:skip'
  | 'edge:error'
  | 'transaction:start'
  | 'transaction:settle'
  | 'transaction:complete'
  | 'command:plan'
  | 'command:execute'
  | 'command:result'
  | 'command:block';

export interface ObserveContext {
  event: ObserveEvent;
  requestIndex: number;
  timestamp: number;
  data: unknown;
}

export type Observer = (context: ObserveContext) => void;

export interface TimelineObserverOptions {
  at?: Timepoint;
  streaming?: boolean;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  13. Feature                                                              ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface FeatureDefinition<TConfig = void> {
  readonly name: string;
  readonly factory: (config: TConfig) => void;
  readonly options?: FeatureOptions;
}

export interface FeatureOptions {
  dependsOn?: string[];
  /** 包命名空间。Feature 内声明的时间轴、AutoLink、反应、片段会自动加上此前缀。 */
  package?: string;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  14. Agent 构造配置                                                        ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

export interface AgentOptions {
  timelines?: TimelineRef[];
  propagation?: PropagationConfig;
  /**
   * 当为 `true` 时，`await write()` 传播结束后自动执行反应，
   * 此时 `execute()` 为 no-op。
   * 当为 `false` 时，需显式调用 `execute()` 手动执行反应。
   * @default true
   */
  autoExecute?: boolean;
}

export interface AdvanceOptions {
  cancelPrevious?: boolean;
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  15. 生命周期钩子                                                         ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * onAdvance 钩子回调：advance() 推进指针后调用。
 * @param requestIndex 推进后的新 current
 * @param write 受控的关键帧写入函数
 */
export type OnAdvanceCallback = (
  requestIndex: number,
  write: LifecycleWriteFn,
) => void;

/**
 * onRewind 钩子回调：rewind() 回退即将执行时调用。
 * @param requestIndex 当前即将回退的 current
 * @param write 受控的关键帧写入函数
 */
export type OnRewindCallback = (
  requestIndex: number,
  write: LifecycleWriteFn,
) => void;

/** 生命周期钩子受控写入函数 */
export type LifecycleWriteFn = <T = FrameValue>(
  timeline: string,
  value: T,
  at: number,
  mode?: KeyframeWriteMode,
) => void;

/**
 * onInitialize 钩子回调：所有 Feature 注册完毕、DAG 校验后调用。
 * 可用于跨 Feature 数据聚合、扩展初始化等。
 * @param agent Agent 实例（只读操作安全，写入操作也允许）
 */
export type OnInitializeCallback = (agent: any) => void;

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  16. 动态提示词时间轴 (Prompt Timeline)                                     ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * 提示词变量 AST — 解析 `{{ timeline[timepoint].path }}` 的结果。
 */
export interface PromptVariable {
  /** 原始匹配文本，如 `{{ hp[-1].current }}` */
  raw: string;
  /** 依赖的时间轴名 */
  timeline: string;
  /** 时间点修饰符：'current'(默认) | 'first' | -1 | -2 等 */
  timepoint?: Timepoint;
  /** 对象属性路径，如 ['profile', 'name'] */
  path?: string[];
}

/**
 * 容器选择指令 AST — 解析 `{% select "tag" sort="..." limit=N %}` 的结果。
 */
export interface ContainerSelectDirective {
  /** 原始匹配文本 */
  raw: string;
  /** 选择的标签（必需） */
  tag: string;
  /** 排序规则，如 'priority:desc' */
  sort?: string;
  /** 最大条目数 */
  limit?: number;
  /** 权重阈值 */
  threshold?: number;
}

/**
 * 编译后的动态提示词 AST。
 */
export interface CompiledPrompt {
  /** 原始提示词字符串 */
  raw: string;
  /** 提示词中引用的变量列表 */
  variables: PromptVariable[];
  /** 提示词中的容器选择指令列表 */
  selects: ContainerSelectDirective[];
  /** 所有依赖的时间轴名（从 variables 中提取，用于 DAG 注册） */
  dependencies: string[];
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  17. 提示词片段注册表 (PromptFragment)                                      ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * 提示词片段定义 — 通过 usePromptFragment 注册到全局注册表。
 * 片段是非时间轴的静态/半静态内容，由容器选择器 {% select %} 聚合引入。
 */
export interface PromptFragmentDefinition {
  /** 片段内容（可包含 {{ }} 模板变量，在容器注入后统一替换） */
  content: string;
  /** 标签，用于容器选择器筛选 */
  tags: string[] | Record<string, number>;
  /** 优先级，用于排序（数值越大越靠前） */
  priority?: number;
  /** 动态启用条件 */
  enabled?: (ctx: PromptFragmentContext) => boolean;
  /** 附加元数据 */
  metadata?: Record<string, unknown>;
}

/**
 * 存储在注册表中的完整片段信息。
 */
export interface PromptFragment extends PromptFragmentDefinition {
  /** 片段唯一标识 */
  id: string;
  /** 归属 Feature 名 */
  featureName: string;
}

/**
 * PromptFragment 动态条件的上下文。
 */
export interface PromptFragmentContext {
  read: ReadFn;
}

/**
 * 容器选择选项（编程式 API）。
 */
export interface ContainerSelectOptions {
  /** 按标签筛选 */
  tags: string | string[];
  /** 排序规则 */
  sort?: { by: 'priority' | 'weight'; order: 'asc' | 'desc' };
  /** 最大条目数 */
  limit?: number;
  /** 权重阈值 */
  threshold?: number;
  /** 权重组合策略 */
  weightStrategy?: 'max' | 'avg' | 'sum';
}

// ╔═══════════════════════════════════════════════════════════════════════════╗
// ║  18. 快照 / 持久化 (Snapshot)                                              ║
// ╚═══════════════════════════════════════════════════════════════════════════╝

/**
 * 单帧序列化数据。
 * 不含运行时生成字段（id、version、valueType），restore 时由引擎重新生成。
 */
export interface SnapshotFrame {
  requestIndex: number;
  value:        FrameValue;
  frameType:    FrameType;
  sourceType:   FrameSourceType;
  status:       FrameStatus;
  createdAt:    number;
  updatedAt:    number;
  metadata?:    Record<string, unknown>;
}

/** 单条时间轴的序列化数据 */
export interface SnapshotTimeline {
  frames: SnapshotFrame[];
}

/**
 * Agent 快照 — `agent.snapshot()` 的返回值，可直接 JSON 序列化。
 * 传入 `agent.restore(snapshot)` 可还原状态。
 */
export interface AgentSnapshot {
  /** 格式版本，当前为 1 */
  version:          1;
  /** 序列化时间戳（ms） */
  savedAt:          number;
  /** 序列化时的 current 时间点 */
  currentTimepoint: number;
  /** 序列化时的 first 时间点 */
  firstTimepoint:   number;
  /** 各时间轴数据，key 为全限定时间轴名 */
  timelines:        Record<string, SnapshotTimeline>;
}

/**
 * `agent.snapshot()` 的配置选项。
 */
export interface SnapshotOptions {
  /**
   * 要序列化的时间轴范围。
   *
   * - `'*'`（默认）：所有时间轴，根据自动排除规则过滤。
   * - `string[]`：白名单，只序列化列出的时间轴（自动排除规则仍然生效，
   *   除非对应时间轴显式设置了 `persist: true`）。
   * - `{ exclude: string[] }`：黑名单，排除列出的时间轴，其余按自动规则处理。
   */
  timelines?: '*' | string[] | { exclude: string[] };
  /**
   * 要包含的帧类型，默认 `['key']`（只序列化关键帧，跳过派生帧）。
   * 传入 `['key', 'auto']` 可同时序列化派生帧（还原时跳过 DAG 重算）。
   */
  frameTypes?: Array<FrameType>;
  /**
   * 每条时间轴最多保留多少帧（取最新 N 帧），默认全部。
   */
  maxFrames?: number;
  /**
   * 是否跳过 `status: 'streaming'` 的未完成帧，默认 `true`。
   */
  skipStreaming?: boolean;
}

/**
 * `agent.restore()` 的配置选项。
 */
export interface RestoreOptions {
  /**
   * 是否还原时间点指针（currentTimepoint / firstTimepoint），默认 `true`。
   * 设为 `false` 时只还原帧数据，指针保持现有位置。
   */
  restorePointer?: boolean;
  /**
   * 合并模式：`true` 表示只写入快照中有帧的位置，不清除现有数据；
   * `false`（默认）表示全量还原，先清空再写入。
   */
  merge?: boolean;
}
