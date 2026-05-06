# 第 5 章：惰性帧与高级填充策略

> **前置阅读**：[第 4 章：自动派生](./04-auto-derive.md)

`reactionFrame` 在**写入时主动计算**——上游一变，立即触发下游级联。但有些场景你只想在**读取时按需计算**，不需要参与 DAG、不需要写入真实帧、不需要触发级联。

`lazyFrame()` 就是为此设计的。它是专门读取时通过同步执行 `compute` 返回合成帧的 `fill` 策略。

## 基础用法

**示例 5-1**
```ts
import { Agent, lazyFrame } from 'chronoai';

const agent = new Agent();
agent.defineTimeline<string>({ name: 'messages' });

// 每次 read('token-count', n) 时实时计算，不写入任何帧
agent.defineTimeline<number>({
  name: 'token-count',
  fill: lazyFrame({
    compute(ctx) {
      const msg = ctx.read<string>('messages', ctx.at)?.value;
      return msg ? msg.length : 0;
    },
  }),
});

agent.initialize();

agent.write('messages', '你好！');
console.log(agent.read('token-count')?.value);   // → 3（实时计算，无需 write）
```

`compute` 接收一个 `ctx` 上下文对象：

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `ctx.at` | `number` | 当前读取的时间点 |
| `ctx.read` | `ReadFn` | 读取其他时间轴（支持时间点、`'*'`、`ReadRange`） |
| `ctx.collect` | `collect()` | 范围收集，同 `reactionFrame` 中的 `collect` |

`compute` 返回 `undefined` 表示无值——读取结果为 `null`。

## 更多示例

### 格式化展示

**示例 5-2**
```ts
agent.defineTimeline<string>({
  name: 'display-score',
  fill: lazyFrame({
    compute(ctx) {
      const score = ctx.read<number>('score', ctx.at)?.value;
      if (score == null) return undefined;
      return `得分：${score.toFixed(1)}`;
    },
  }),
});
```

### 跨时间轴聚合

**示例 5-3**
```ts
agent.defineTimeline<number>({
  name: 'total-cost',
  fill: lazyFrame({
    compute(ctx) {
      const frames = ctx.read<number>('cost', '*') ?? [];
      return frames.reduce((sum, f) => sum + (f?.value ?? 0), 0);
    },
  }),
});
```

### 范围收集（collect）

**示例 5-4**
```ts
agent.defineTimeline<string>({
  name: 'history-summary',
  fill: lazyFrame({
    compute(ctx) {
      const items = ctx.collect<string>({
        select: ['user-input'],
        from: 1,
        to: { request: ctx.at },
      });
      return items.join(' | ');
    },
  }),
});
```

## 与 reactionFrame 的区别

| | `reactionFrame` | `lazyFrame` |
| --- | --- | --- |
| 求值时机 | 传播时（上游变化即触发） | 读取时（调用 `read()` 才触发） |
| DAG 参与 | ✅ 注册 AutoLink | ❌ 不注册 |
| 写入帧 | ✅ 真实帧（frameType: `'auto'`） | ❌ 合成帧（frameType: `'tween'`） |
| 触发级联 | ✅ | ❌ |
| 需要 triggers | 是（对象形式声明依赖） | 否 |
| 异步 compute | 支持 | 仅同步 |

**选择原则**：如果计算结果需要被其他时间轴观察或触发下游逻辑，用 `reactionFrame`；如果只是做只读的视图层推导，用 `lazyFrame`。

## 递归读取保护

`lazyFrame` 的 `compute` 内部允许读取其他 `lazyFrame` 时间轴，但最多允许嵌套 **10 层**——超出会抛出错误，防止循环依赖导致无限递归。

## 其他高级填充策略

除了 `lazyFrame`，ChronoAI 还有另外两种专用于**读取时按需插值计算**的且不参与 DAG 传播的填充策略：

### 间隔填充 (`intervalFill`)

这是前向保持 `'hold'` 的变体：在前一个关键帧之后，每 `interval` 个时间点的一个周期中，只让前 `count` 个空位置沿用前一关键帧的值，其余由于未命中而返回 `null`。

**示例 5-5**
```ts
import { intervalFill } from 'chronoai';

// 举例：每 3 个回合一周期，仅顺延填充第 1 帧
// 实际效果 ->  前值 | null | null | 前值 | null | null | ...
agent.defineTimeline<string>({
  name: 'buff-status',
  fill: intervalFill({ interval: 3, count: 1 })
});
```

如果不传 `count`，它默认等于 `interval`（即 `fill: intervalFill({ interval: 1 })`），等效于全局全覆盖保留的 `'hold'`。

### 自定义填充 (`customFill`)

当你不仅需要知道当前时刻 `at`，还需要**前后关键帧**一起用于计算（如平滑动画和线性插值），可以使用 `customFill`。

**示例 5-6**
```ts
import { customFill } from 'chronoai';

agent.defineTimeline<number>({
  name: 'progress',
  // context 暴露出 at, read, collect, 以及关键帧 prev 和 next
  fill: customFill(({ prev, next, at }) => {
    if (!prev || !next) return null; // 如果两端没有支撑点，返回空
    const passed = at - prev.at;
    const total = next.at - prev.at;
    return prev.value + (next.value - prev.value) * (passed / total);
  })
});
```

`customFill` 也是在 `read()` 此时间轴时惰性调用的，由于可以拿全 `read` 和 `collect` 甚至首尾帧指针，它的灵活性非常高——你只需要始终避免去写入状态即可。

> 注意：`intervalFill` 和 `customFill` 虽然都有自定义计算能力，**但它们依然属于纯读取推导，既不产生关键帧，不写入副作用，也不参与通过 DAG 的引擎联动**。

## 小结

| API | 作用 |
| --- | --- |
| `lazyFrame({ compute })` | 创建惰性推导帧，读取时基于 `ctx.read` 和 `ctx.collect` 按需求值计算 |
| `intervalFill({ interval, count? })` | 创建间隔填充策略（`hold` 的周期阻断版） |
| `customFill(compute)` | 创建能感知到 **前一个/后一个关键帧 (prev/next)** 的高级惰性插入算法 |

## 下一步

自动派生和惰性帧都是**纯计算**。当你需要执行副作用（调用 API、发送请求、写入日志）时，就要用到**命令 (Command)** 了。[第 6 章：命令系统](./06-reactions.md) 将介绍如何声明命令并利用两阶段机制处理副作用。
