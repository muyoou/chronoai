// ─── ChronoAI Engine — Utility Functions ─────────────────────────────────────

let _counter = 0;

/** 生成全局唯一 ID（轻量级，非 UUID） */
export function uid(prefix = ''): string {
  const ts = Date.now().toString(36);
  const seq = (_counter++).toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return prefix ? `${prefix}_${ts}${seq}${rand}` : `${ts}${seq}${rand}`;
}

/** 推断值类型标识 */
export function inferValueType(
  value: unknown
): 'text' | 'number' | 'boolean' | 'object' | 'array' | 'messages' {
  if (value === null || value === undefined) return 'text';
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) {
    // 检测是否为 ChatMessage[] 格式
    if (
      value.length > 0 &&
      typeof value[0] === 'object' &&
      value[0] !== null &&
      'role' in value[0] &&
      'content' in value[0]
    ) {
      return 'messages';
    }
    return 'array';
  }
  return 'object';
}

/** 判断是否为 TimelineRef */
export function isTimelineRef(value: unknown): value is import('./types.js').TimelineRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__brand' in value &&
    (value as any).__brand === 'TimelineRef'
  );
}

/** 从 TriggerSelector 中提取时间轴名称 */
export function resolveTriggerName(selector: unknown): string {
  if (typeof selector === 'string') return selector;
  if (isTimelineRef(selector)) return selector.name;
  if (
    typeof selector === 'object' &&
    selector !== null &&
    'timeline' in selector
  ) {
    const tl = (selector as any).timeline;
    return typeof tl === 'string' ? tl : tl.name;
  }
  throw new Error(`Invalid trigger selector: ${JSON.stringify(selector)}`);
}

/** 创建 TimelineRef */
export function createTimelineRef<T = any>(name: string): { readonly name: string; readonly __brand: 'TimelineRef' } {
  return Object.freeze({ name, __brand: 'TimelineRef' as const }) as any;
}

/** 判断是否为 ReactionFrame（通过 brand 标记） */
export function isReactionFrame(value: unknown): value is import('./types.js').ReactionFrame {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__brand' in value &&
    (value as any).__brand === 'ReactionFrame'
  );
}

/** 判断是否为 LazyFrame（通过 brand 标记） */
export function isLazyFrame(value: unknown): value is import('./types.js').LazyFrame {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__brand' in value &&
    (value as any).__brand === 'LazyFrame'
  );
}

/** 判断是否为 IntervalFill（通过 brand 标记） */
export function isIntervalFill(value: unknown): value is import('./types.js').IntervalFill {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__brand' in value &&
    (value as any).__brand === 'IntervalFill'
  );
}

/** 判断是否为 CustomFill（通过 brand 标记） */
export function isCustomFill(value: unknown): value is import('./types.js').CustomFill {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__brand' in value &&
    (value as any).__brand === 'CustomFill'
  );
}

/**
 * 创建间隔填充策略。
 * 在前一个关键帧之后，每 interval 个时间点中填充 count 个（顺延前一关键帧的值）。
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
export function intervalFill<T = any>(config: {
  interval: number;
  count?: number;
}): import('./types.js').IntervalFill<T> {
  if (config.interval < 1) {
    throw new Error('intervalFill: interval 必须 >= 1');
  }
  if (
    config.count !== undefined &&
    (config.count < 1 || config.count > config.interval)
  ) {
    throw new Error('intervalFill: count 必须在 1 和 interval 之间');
  }
  return Object.freeze({
    __brand: 'IntervalFill' as const,
    interval: config.interval,
    count: config.count,
  });
}

/**
 * 创建自定义填充策略。
 * compute 函数在读取时惰性执行，不参与 DAG，不写入帧，不触发级联。
 *
 * @example
 * ```ts
 * fill: customFill<string>(({ prev, at }) => {
 *   if (!prev) return null;
 *   return `${prev.value} (t=${at})`;
 * })
 * ```
 */
export function customFill<T = any>(
  compute: (ctx: import('./types.js').CustomFillContext<T>) => T | null,
): import('./types.js').CustomFill<T> {
  return Object.freeze({
    __brand: 'CustomFill' as const,
    compute,
  });
}

// ─── 包命名空间 ─────────────────────────────────────────────────────────────

/** 包名分隔符 */
export const PACKAGE_SEPARATOR = '/';

/**
 * 解析完整限定名，拆分为 [package, localName]。
 *
 * - `'llm/final-prompt'` → `['llm', 'final-prompt']`
 * - `'player-state'`     → `[undefined, 'player-state']`
 */
export function parseName(fullName: string): [string | undefined, string] {
  const idx = fullName.indexOf(PACKAGE_SEPARATOR);
  if (idx > 0 && idx < fullName.length - 1) {
    return [fullName.slice(0, idx), fullName.slice(idx + 1)];
  }
  return [undefined, fullName];
}

/**
 * 解析名称，附加当前包上下文。
 *
 * 规则：
 * 1. `raw` 已含 `/` → 完整限定名，直接返回
 * 2. `currentPackage` 存在 → 返回 `${currentPackage}/${raw}`
 * 3. 否则 → 原样返回（向后兼容）
 */
export function qualifyName(raw: string, currentPackage: string | undefined): string {
  if (raw.includes(PACKAGE_SEPARATOR)) return raw;
  if (currentPackage) return `${currentPackage}${PACKAGE_SEPARATOR}${raw}`;
  return raw;
}

/**
 * 创建反应帧 — 和关键帧同级的帧类型。
 *
 * 放置方式：
 * - `fill: reactionFrame({ ... })`  — 填充所有空位
 * - `agent.set(ref, reactionFrame({ ... }))`  — 放置在当前位置
 * - `agent.set(ref, reactionFrame({ ... }), 5)` — 放置在特定位置
 *
 * triggers 使用对象形式：`reactionFrame({ triggers: { a: refA, b: refB }, compute({ a, b }) { a?.value } })`
 */
export function reactionFrame<T, D extends Record<string, import('./types.js').TriggerSelector>>(config: {
  triggers: D;
  compute: (context: import('./types.js').AutoContext<NoInfer<D>>) => T | undefined;
  when?: (context: import('./types.js').AutoContext<NoInfer<D>>) => boolean;
  maxFrames?: number;
  streaming?: boolean | { every: number };
}): import('./types.js').ReactionFrame<T, D> {
  return Object.freeze({
    __brand: 'ReactionFrame' as const,
    triggers: config.triggers,
    compute: config.compute,
    when: config.when,
    maxFrames: config.maxFrames,
    streaming: config.streaming,
  });
}

/**
 * 创建惰性帧 — 读取时按需计算的填充策略。
 *
 * 不参与 DAG，不写入帧，不触发级联。
 * 每次 read() 时同步执行 compute，返回合成帧。
 *
 * @example
 * ```ts
 * useTimeline<number>({
 *   name: 'token-count',
 *   fill: lazyFrame({
 *     compute(ctx) {
 *       const msg = ctx.read('messages', ctx.at)?.value;
 *       return msg ? countTokens(msg) : 0;
 *     },
 *   }),
 * });
 * ```
 */
export function lazyFrame<T>(config: {
  compute: (context: import('./types.js').LazyContext) => T | undefined;
}): import('./types.js').LazyFrame<T> {
  return Object.freeze({
    __brand: 'LazyFrame' as const,
    compute: config.compute,
  });
}
