// ─── @muyoo/ai-core — Public API ─────────────────────────────────────────────
//
// ChronoAI Engine v4 — Timeline Core
// 引擎内核：时间轴、关键帧与补间、反应帧（含 AutoLink）、命令和事务观察者。
// 请求生命周期由可选的内置 RequestLifecycleFeature 提供。

// ── Agent ────────────────────────────────────────────────────────────────────
export { Agent } from './Agent.js';
export { WriteResultChain } from './Agent.js';

// ── 内置 Feature ─────────────────────────────────────────────────────────────
export { RequestLifecycleFeature } from './RequestLifecycleFeature.js';

// ── .prompt 文件格式解析器（纯字符串，无 I/O）────────────────────────────────
export { parsePromptFile } from './PromptLoader.js';
export type { PromptFileResult } from './PromptLoader.js';

// ── Feature 定义与 Hooks ─────────────────────────────────────────────────────
export {
  defineFeature,
  withPackage,
  useTimeline,
  useAutoLink,
  /** @deprecated Use useAutoLink instead */
  useAutoLink as useDerive,
  useCommand,
  useCommandExecutor,
  useObserver,
  useOnAdvance,
  useOnRewind,
  useOnInitialize,
  usePromptFragment,
  useParameter,
} from './FeatureContext.js';
export type { FeatureRegistrations } from './FeatureContext.js';

// ── Command Kind ────────────────────────────────────────────────────────────
export { defineCommandKind } from './CommandKind.js';

// ── Utilities ────────────────────────────────────────────────────────────────
export { createTimelineRef, reactionFrame, isReactionFrame, lazyFrame, isLazyFrame, intervalFill, isIntervalFill, customFill, isCustomFill, qualifyName, parseName, PACKAGE_SEPARATOR } from './utils.js';
// ── ContainerSelector（纯函数）──────────────────────────────────────────────────────
export { selectFragments, selectAndJoin } from './ContainerSelector.js';
// ── 核心类型 ─────────────────────────────────────────────────────────────────
export type {
  // 基础值
  FrameValue,
  FrameValueType,
  FrameSourceType,
  FrameStatus,

  // 时间点
  Timepoint,
  RelativeTimepoint,
  OffsetTimepoint,
  RequestTimepoint,

  // 帧
  TimelineFrame,
  FrameType,

  // 时间轴
  TimelineDefinition,
  TimelineRetain,
  TimelineStorage,
  TimelineFill,
  TimelineTween,
  TweenFunction,
  ReactionFrame,
  AutoConfig,
  AutoContext,
  LazyFrame,
  LazyContext,
  IntervalFill,
  CustomFill,
  CustomFillContext,
  TimelineRef,
  TimelineAutoConfig,

  // 触发器
  TriggerOrigin,
  TriggerSelector,

  // 上下文
  EdgeContext,
  ReadFn,
  ReadRange,
  SetFn,
  CollectOptions,

  // AutoLink
  AutoLinkConfig,
  PropagationFailurePolicy,

  // 反应
  CommandSheet,
  CommandKind,
  CommandConfig,
  CommandRunAt,
  CommandExecutorFn,
  CommandExecutorHelpers,

  // 流式写入
  KeyframeStreamer,

  // 传播
  WriteInstruction,
  KeyframeWriteMode,
  WriteOptions,
  PropagateOptions,
  PropagationResult,
  PropagationConfig,
  TransactionSnapshot,

  // 请求状态
  RequestStatus,
  RequestTime,

  // 观察者
  ObserveEvent,
  ObserveContext,
  Observer,
  TimelineObserverOptions,

  // Feature
  // Feature
  FeatureDefinition,
  FeatureOptions,

  // 参数
  ParameterOptions,

  // Agent
  AgentOptions,
  AdvanceOptions,

  // 生命周期钩子
  OnAdvanceCallback,
  OnRewindCallback,
  OnInitializeCallback,
  LifecycleWriteFn,

  // 动态提示词时间轴
  PromptVariable,
  ContainerSelectDirective,
  CompiledPrompt,

  // 提示词片段
  PromptFragmentDefinition,
  PromptFragment,
  PromptFragmentContext,
  ContainerSelectOptions,

  // 快照 / 持久化
  AgentSnapshot,
  SnapshotFrame,
  SnapshotTimeline,
  SnapshotOptions,
  RestoreOptions,
} from './types.js';

// ── Backward Compatibility Aliases ───────────────────────────────────────────
/** @deprecated Use reactionFrame instead */
export { reactionFrame as auto } from './utils.js';
/** @deprecated Use AutoLinkConfig instead */
export type { AutoLinkConfig as DeriveConfig } from './types.js';
