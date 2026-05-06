// ─── ChronoAI Engine — Feature Context & Hooks ──────────────────────────────
//
// defineFeature 工厂函数执行期间的全局上下文，
// 收集 useTimeline / useAutoLink / useCommand / useCommandExecutor / useObserver 的注册信息。

import type {
  TimelineDefinition,
  TimelineRef,
  AutoLinkConfig,
  CommandConfig,
  CommandKind,
  CommandExecutorFn,
  FeatureDefinition,
  FeatureOptions,
  TimelineObserverOptions,
  TimelineFrame,
  OnAdvanceCallback,
  OnRewindCallback,
  OnInitializeCallback,
  PromptFragmentDefinition,
  ParameterOptions,
} from './types.js';
import { createTimelineRef, uid, qualifyName, parseName } from './utils.js';

// ─── 收集结果 ─────────────────────────────────────────────────────────────

export interface FeatureRegistrations {
  featureName: string;
  /** 包命名空间（来自 FeatureOptions.package 或名称中的 '/' 前缀） */
  package: string | undefined;
  timelines: TimelineDefinition[];
  timelineRefs: string[];
  autoLinks: AutoLinkConfig[];
  commands: CommandConfig[];
  commandExecutors: { kind: string; executor: CommandExecutorFn }[];
  observers: {
    timeline: string;
    callback: (frame: TimelineFrame) => void;
    options?: TimelineObserverOptions;
  }[];
  onAdvanceHooks: OnAdvanceCallback[];
  onRewindHooks: OnRewindCallback[];
  onInitializeHooks: OnInitializeCallback[];
  promptFragments: { id: string; definition: PromptFragmentDefinition }[];
}

// ─── 全局上下文 ──────────────────────────────────────────────────────────────

let _currentContext: FeatureRegistrations | null = null;

function ensureContext(): FeatureRegistrations {
  if (!_currentContext) {
    throw new Error(
      'Hook called outside defineFeature factory. useTimeline / useAutoLink / useCommand / useCommandExecutor / useObserver can only be called inside a defineFeature factory function.'
    );
  }
  return _currentContext;
}

/** 在当前 Feature 包上下文中解析名称 */
function qualify(raw: string): string {
  return qualifyName(raw, _currentContext?.package);
}

// ─── Hooks ───────────────────────────────────────────────────────────────────

/**
 * 声明或引用时间轴。
 * - 传入 TimelineDefinition 对象 → 声明（owner）
 * - 传入字符串 → 引用（consumer）
 */
export function useTimeline<T = any>(
  defOrName: TimelineDefinition<T> | string
): TimelineRef<T> {
  const ctx = ensureContext();

  if (typeof defOrName === 'string') {
    // 引用模式：解析限定名
    const qualified = qualify(defOrName);
    ctx.timelineRefs.push(qualified);
    return createTimelineRef<T>(qualified) as TimelineRef<T>;
  }

  // 声明模式：给 name 加上包前缀
  const qualifiedName = qualify(defOrName.name);
  const qualifiedDef = { ...defOrName, name: qualifiedName } as TimelineDefinition;
  ctx.timelines.push(qualifiedDef);
  return createTimelineRef<T>(qualifiedName) as TimelineRef<T>;
}

/**
 * 声明 AutoLink。
 * @param id 可选的唯一标识，省略时自动生成
 * @param config 配置（不含 id）
 */
export function useAutoLink(id: string, config: Omit<AutoLinkConfig, 'id'>): void;
export function useAutoLink(config: AutoLinkConfig): void;
export function useAutoLink(
  idOrConfig: string | AutoLinkConfig,
  maybeConfig?: Omit<AutoLinkConfig, 'id'>
): void {
  const ctx = ensureContext();
  let config: AutoLinkConfig;

  if (typeof idOrConfig === 'string') {
    config = { ...maybeConfig!, id: qualify(idOrConfig) };
  } else {
    config = { ...idOrConfig, id: idOrConfig.id ? qualify(idOrConfig.id) : uid('af') };
  }

  // qualify 输出目标时间轴名
  if (config.to) {
    config = { ...config, to: config.to.map(qualify) };
  }

  ctx.autoLinks.push(config);
}

/**
 * 声明命令。
 */
export function useCommand(id: string, config: Omit<CommandConfig, 'id'>): void;
export function useCommand(config: CommandConfig): void;
export function useCommand(
  idOrConfig: string | CommandConfig,
  maybeConfig?: Omit<CommandConfig, 'id'>
): void {
  const ctx = ensureContext();
  let config: CommandConfig;

  if (typeof idOrConfig === 'string') {
    config = { ...maybeConfig!, id: qualify(idOrConfig) };
  } else {
    config = { ...idOrConfig, id: idOrConfig.id ? qualify(idOrConfig.id) : uid('cmd') };
  }

  ctx.commands.push(config);
}

/**
 * 注册命令执行器。
 */
export function useCommandExecutor<T>(
  kind: CommandKind<T>,
  executor: CommandExecutorFn<T>
): void {
  const ctx = ensureContext();
  ctx.commandExecutors.push({ kind: kind.kind, executor: executor as CommandExecutorFn });
}

/**
 * Feature 内部注册时间轴观察者。
 */
export function useObserver<T = any>(
  refOrName: TimelineRef<T> | string,
  callback: (frame: TimelineFrame<T>) => void,
  options?: TimelineObserverOptions
): void {
  const ctx = ensureContext();
  const rawName = typeof refOrName === 'string' ? refOrName : refOrName.name;
  const name = qualify(rawName);
  ctx.observers.push({
    timeline: name,
    callback: callback as (frame: TimelineFrame) => void,
    options,
  });
}

/**
 * 注册 onAdvance 生命周期钩子。
 * 在 agent.advance() 推进指针后调用。
 */
export function useOnAdvance(callback: OnAdvanceCallback): void {
  const ctx = ensureContext();
  ctx.onAdvanceHooks.push(callback);
}

/**
 * 注册 onRewind 生命周期钩子。
 * 在 agent.rewind() 执行回退前调用。
 */
export function useOnRewind(callback: OnRewindCallback): void {
  const ctx = ensureContext();
  ctx.onRewindHooks.push(callback);
}

/**
 * 注册提示词片段到全局注册表。
 * 片段是非时间轴的静态/半静态内容，由容器选择器 {% select %} 聚合引入。
 */
export function usePromptFragment(id: string, definition: PromptFragmentDefinition): void {
  const ctx = ensureContext();
  ctx.promptFragments.push({ id: qualify(id), definition });
}

/**
 * 注册 onInitialize 生命周期钩子。
 * 在所有 Feature 注册完毕、DAG 校验通过后执行。
 * 可用于跨 Feature 数据聚合、扩展初始化等。
 *
 * 回调接收 Agent 实例，可以调用 read/set/getRegistrations 等方法。
 */
export function useOnInitialize(callback: OnInitializeCallback): void {
  const ctx = ensureContext();
  ctx.onInitializeHooks.push(callback);
}

/**
 * 声明持久化参数。
 *
 * 语法糖，等价于：
 * 1. `useTimeline({ name, fill: 'hold', defaultValue, metadata: { __parameter: true } })`
 * 2. `useOnAdvance` 钩子：advance 时以 `init` 模式写入默认值（已有帧则跳过）
 *
 * 返回该参数的时间轴句柄（`TimelineRef<T>`），可用于 `agent.read(ref)` / `agent.set(ref, value)` / 作为 trigger。
 *
 * @example
 * ```typescript
 * const hp = useParameter<number>('hp', { default: 100 });
 *
 * // 在反应帧或 autoLink 中读取
 * reactionFrame({ triggers: [hp], compute({ read }) {
 *   return read(hp, 'current')?.value;
 * }})
 *
 * // 在运行时写入
 * agent.set(hp, 95);
 * ```
 */
export function useParameter<T>(
  name: string,
  options: ParameterOptions<T>
): TimelineRef<T> {
  const ctx = ensureContext();
  const qualifiedName = qualify(name);

  const def: TimelineDefinition<T> = {
    name: qualifiedName,
    fill: 'hold' as any,
    defaultValue: options.default as any,
    ...(options.retain != null ? { retain: options.retain } : {}),
    metadata: {
      ...options.metadata,
      __parameter: true,
    },
  };

  ctx.timelines.push(def as TimelineDefinition);

  // advance 时以 init 模式写入默认值（已有帧则跳过）
  ctx.onAdvanceHooks.push((requestIndex, write) => {
    write(qualifiedName, options.default, requestIndex, 'init');
  });

  return createTimelineRef<T>(qualifiedName) as TimelineRef<T>;
}

// ─── defineFeature ───────────────────────────────────────────────────────────

/**
 * 定义一个 Feature。
 * 工厂函数在 agent.use() 时执行，期间 hooks 注册被收集。
 */
export function defineFeature<TConfig = void>(
  name: string,
  factory: (config: TConfig) => void,
  options?: FeatureOptions
): FeatureDefinition<TConfig> {
  // 支持从名称中解析包：'llm/message-builder' → package='llm', name='llm/message-builder'
  // options.package 显式指定时优先
  const [inferredPkg] = parseName(name);
  const resolvedOptions: FeatureOptions = {
    ...options,
    package: options?.package ?? inferredPkg,
  };
  return {
    name,
    factory,
    options: resolvedOptions,
  };
}

/**
 * 创建一个指定包命名空间的 Feature 副本。
 * 允许同一 Feature 在不同包命名空间下多次注册。
 *
 * ```ts
 * agent
 *   .use(withPackage(PromptLoaderFeature, 'identity'), { files: ['identity.prompt'] })
 *   .use(withPackage(PromptLoaderFeature, 'rules'),    { files: ['rules.prompt'] });
 * ```
 */
export function withPackage<TConfig>(
  feature: FeatureDefinition<TConfig>,
  pkg: string
): FeatureDefinition<TConfig> {
  const [, localName] = parseName(feature.name);
  return {
    ...feature,
    name: `${pkg}/${localName}`,
    options: { ...feature.options, package: pkg },
  };
}

// ─── 执行工厂函数并收集注册信息 ─────────────────────────────────────────────

export function executeFeatureFactory<TConfig>(
  feature: FeatureDefinition<TConfig>,
  config: TConfig
): FeatureRegistrations {
  const pkg = feature.options?.package;
  const registrations: FeatureRegistrations = {
    featureName: feature.name,
    package: pkg,
    timelines: [],
    timelineRefs: [],
    autoLinks: [],
    commands: [],
    commandExecutors: [],
    observers: [],
    onAdvanceHooks: [],
    onRewindHooks: [],
    onInitializeHooks: [],
    promptFragments: [],
  };

  _currentContext = registrations;
  try {
    feature.factory(config);
  } finally {
    _currentContext = null;
  }

  return registrations;
}
