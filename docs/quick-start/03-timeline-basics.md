# 第 3 章：时间轴基础

上一章我们在单个时间点上读写数据。但 ChronoAI 的真正威力在于**多时间点**——就像录音机可以不断录制新的段落一样。

## 时间指针与相对时间

在 ChronoAI 中，引擎内部维护着一个**时间指针**（Time Pointer），你可以通过 `agent.current` 获取当前指针的位置。Agent 刚初始化完成时，时间指针停留在 `0`。

当你调用 `agent.write()` 没有指定具体时间时，数据默认都会写入到 `current` 所在的时间点。整个 Agent 级别的状态也会随着这根指针统一推进。

除了使用绝对数字（如 `0`, `1`, `2`）来定位时间外，ChronoAI 几乎所有的 API（读写、流式处理、反应帧等）都支持传入语义化的**相对时间标识（Timepoint）**：

- `'current'`：当前时间指针所在的位置（默认行为）
- `'prev'`：上一个时间点（等同于 `current - 1`）
- `'next'`：下一个时间点（等同于 `current + 1`），用于向尚未推进的时间点预写数据
- `'first'`：引擎保留的第一个时间点（如果没有因为策略被回收，即为 0）
- `'latest'`：**该条特定时间轴上**最后一个被实际写入过真实值的时间点
- `{ offset: N }`：基于当前指针的相对偏移（例如往回推两步 `{ offset: -2 }`，往前看 `{ offset: 1 }`）

![示例 2-10：Timepoint 坐标解析](/diagrams/timeline-2-10.png)

理解了时间指针这个整体坐标系，接下来我们看看如何让时间向前流动。

## advance()：推进时间

为什么要推进时间？在 AI 对话或多步任务中，每进行一轮新的交互（比如用户收到一条新消息，或者游戏进入下一回合），我们都需要一个新的“槽位”来存放这轮新产生的数据，以免覆盖掉之前的历史记录。

调用 `advance()` 就是告诉引擎：“当前这一轮结束了，请往下走一格，为下一轮腾出位置”。

`advance()` 将 Agent 推进到下一个时间点（从 0 开始递增）：

**示例 3-1**
```ts
import { Agent } from 'chronoai';

const agent = new Agent();
agent.defineTimeline<string>({ name: 'message' });
agent.initialize();

// 时间点 0
agent.write('message', '第一条消息');
console.log(agent.current); // → 0

// 推进到时间点 1
agent.advance();
agent.write('message', '第二条消息');
console.log(agent.current); // → 1

// 推进到时间点 2
agent.advance();
agent.write('message', '第三条消息');
console.log(agent.current); // → 2
```

![示例 3-1：Advance 演进过程](/diagrams/timeline-3-1.png)

`agent.current` 返回当前时间点的序号（从 0 开始）。

## rewind() 与 seek()：倒退与定位时间

时间可以往前走，自然也可以往回退。ChronoAI 提供了两个 API：

### rewind(to?)：回退并丢弃数据

如果你在一轮对话中执行出错，或者想支持用户的“撤销”操作，可以使用 `rewind()`。
`rewind` 会将时间指针回退到指定的位置，**并且永久删除该位置之后产生的所有数据（帧），同时中止正在运行的副作用（副作用中止将在下一章讲解）**。

**示例 3-2**
```ts
agent.advance(); // current 变为 3
agent.write('message', '写错的一条消息');

// 撤销并丢弃！
agent.rewind();  // 回退 1 步，current 变回 2，刚才写入的帧被彻底删除
```

![示例 3-2：Rewind 效果图](/diagrams/timeline-3-2.png)

它也支持相对和绝对定位词，比如退回两步 `agent.rewind({ offset: -2 })` 或退回到首个阶段 `agent.rewind('first')`。

### seek(to)：纯游标定位

如果你不想丢弃数据，只是想在历史节点之间跳跃查询数据，应该使用 `seek()`：

**示例 3-3**
```ts
// 时间指针切回 0，但不删除 1 和 2 的任何数据
agent.seek(0); 
console.log(agent.read('message')?.value); // → "第一条消息"

// 再跳回最新的末尾位置
agent.seek('latest'); 
```

![示例 3-3：Seek 游标跳转演示](/diagrams/timeline-3-3.png)

这非常适合在前端构建“查看历史聊天记录”但不产生破坏性变更的逻辑。

## 读取历史帧

你可以通过第二个参数读取任意时间点的帧：

**示例 3-4**
```ts
// 读取当前时间点（默认）
agent.read('message')?.value;         // → "第三条消息"

// 读取绝对时间点
agent.read('message', 0)?.value;      // → "第一条消息"
agent.read('message', 1)?.value;      // → "第二条消息"
agent.read('message', 2)?.value;      // → "第三条消息"

// 读取相对时间点
agent.read('message', 'prev')?.value; // → "第二条消息" (上一个时间点)
agent.read('message', 'first')?.value;// → "第一条消息"
```

![示例 3-4：读取历史帧的多维坐标演示](/diagrams/timeline-3-4.png)

这就像录音机上的多轨录音——每个时间点的数据都被保留，随时可以回放。

## 补间策略 (fill)

如果某条时间轴在某个时间点**没有被写入**，读取时会发生什么？这取决于**补间策略**。

### fill: 'none'（默认）

没有写入就返回 `null`：

**示例 3-5**
```ts
const agent = new Agent();
agent.defineTimeline<number>({
  name: 'score',
  // fill: 'none' 是默认值，可以省略
});
agent.initialize();

// 时间点 0：写入
agent.write('score', 100);

// 时间点 1：不写入
agent.advance();

// 读取时间点 1 → null（因为没有写入）
console.log(agent.read('score')?.value);      // → undefined (frame 为 null)
// 读取时间点 0 → 100（写入过的帧仍然在）
console.log(agent.read('score', 0)?.value);   // → 100
```

![fill: none](/diagrams/timeline-fill-none.png)

### fill: 'hold'（前向保持）

没有写入时，**沿用上一个时间点的值**：

**示例 3-6**
```ts
const agent = new Agent();
agent.defineTimeline<number>({
  name: 'hp',
  fill: 'hold',  // ← 启用前向保持
});
agent.initialize();

// 时间点 0：写入 100
agent.write('hp', 100);

// 时间点 1：不写入
agent.advance();

// 读取时间点 1 → 仍然是 100（从时间点 0 保持过来）
console.log(agent.read('hp')?.value);  // → 100

// 时间点 2：写入 80
agent.advance();
agent.write('hp', 80);

// 读取时间点 2 → 80（有新值了）
console.log(agent.read('hp')?.value);  // → 80
```

![fill: hold](/diagrams/timeline-fill-hold.png)

### 什么时候用哪个？

| 策略 | 语义 | 适合场景 |
| --- | --- | --- |
| `'none'` | 每个时间点独立，不写就没有 | 事件型数据：用户输入、请求状态 |
| `'hold'` | 没写就用上一次的值 | 状态型数据：HP、库存、配置 |

想象一个游戏角色的属性：

![Fill Strategies Comparison](/diagrams/timeline-3-7.png)

### 还有更多 fill 选项

除了 `'none'` 和 `'hold'`，`fill` 还支持更进阶的策略：

- **反应帧 (`reactionFrame()`)**：根据其他时间轴的值自动计算——这是 ChronoAI 最强大的特性之一，[第 4 章](./04-auto-derive.md) 会详细介绍
- **惰性帧 (`lazyFrame()`)**：按需读取时动态推导计算，不触发级联反应，[第 5 章](./05-lazy-frame.md) 介绍
- **间隔填充 (`intervalFill()`)**：在前向保持 (`hold`) 的基础上，每隔 n 帧才向下继承 m 帧
- **自定义填充 (`customFill()`)**：传入自定义函数，基于前后帧进行插值组合

现在只需记住 `'none'` 和 `'hold'` 这两种基本策略就行了。

## collect()：批量收集历史

当你需要收集多个时间点的数据时（比如组装对话历史），`collect()` 比逐个 `read()` 高效得多：

![collect() process](/diagrams/timeline-3-8.png)

**示例 3-8**
```ts
const agent = new Agent();
agent.defineTimeline<string>({ name: 'user-input' });
agent.defineTimeline<string>({ name: 'ai-response' });
agent.initialize();

// 模拟 3 轮对话
agent.write('user-input', '你好');
agent.write('ai-response', '你好！有什么可以帮你的？');

agent.advance();
agent.write('user-input', '今天天气怎么样？');
agent.write('ai-response', '今天晴天，气温 25℃。');

agent.advance();
agent.write('user-input', '谢谢');
agent.write('ai-response', '不客气！');

// 一次性收集所有轮次的对话
const history = agent.collect<{ role: string; content: string }>({
  select: ['user-input', 'ai-response'],
  from: 0,
  to: 'current',
  map: {
    'user-input':   (v) => ({ role: 'user', content: v }),
    'ai-response':  (v) => ({ role: 'assistant', content: v }),
  },
});

console.log(history);
// [
//   { role: 'user',      content: '你好' },
//   { role: 'assistant', content: '你好！有什么可以帮你的？' },
//   { role: 'user',      content: '今天天气怎么样？' },
//   { role: 'assistant', content: '今天晴天，气温 25℃。' },
//   { role: 'user',      content: '谢谢' },
//   { role: 'assistant', content: '不客气！' },
// ]
```

`collect()` 的参数：

| 参数 | 说明 |
| --- | --- |
| `select` | 要收集的时间轴名称列表 |
| `from` | 起始时间点 |
| `to` | 结束时间点（`'current'` 表示当前） |
| `map` | 将原始值转换为目标格式 |

它会按时间顺序遍历所有指定的时间点和时间轴，收集有值的帧，并通过 `map` 转换后返回。

## 完整示例：带有情绪追踪的多轮对话

**示例 3-9**
```ts
import { Agent } from 'chronoai';

const agent = new Agent();

// 用户的对话输入：每轮都是独立的话语，用 'none' (默认)
agent.defineTimeline<string>({ name: 'user-input' });

// 用户的情绪状态：如果这轮没检测到新情绪，就沿用上一轮的，用 'hold'
agent.defineTimeline<string>({ name: 'emotion', fill: 'hold' });

agent.initialize();

// 第 0 轮：开场
agent.write('user-input', '你好，今天天气真不错！');
agent.write('emotion', '高兴');

// 第 1 轮
agent.advance();
agent.write('user-input', '你能帮我查下明天的天气吗？');
// 这轮语气平稳，没有特别表达情绪，所以不写入

// 第 2 轮
agent.advance();
agent.write('user-input', '怎么查个天气这么慢！');
agent.write('emotion', '生气');

// ===== 验证读取结果 =====

// user-input 用 'none' → 第 1 轮有值被记录
console.log(agent.read('user-input', 1)?.value); // → "你能帮我查下明天的天气吗？"

// emotion 用 'hold' → 第 1 轮自动保持了第 0 轮的高兴状态
console.log(agent.read('emotion', 1)?.value);    // → "高兴"

// 获取当前轮次的情绪：
console.log(agent.read('emotion')?.value);       // → "生气"

// 使用 merge 同时 select 两条时间轴，每个时间点合并为一条字符串
const history = agent.collect<string>({
  select: ['user-input', 'emotion'],
  from: 0,
  to: 'current',
  merge: ({ 'user-input': input, emotion }) =>
    `${input}（心情：${emotion}）`,
});

console.log(history);
// → [
//      "你好，今天天气真不错！（心情：高兴）", 
//      "你能帮我查下明天的天气吗？（心情：高兴）", 
//      "怎么查个天气这么慢！（心情：生气）"
//   ]
```

![示例 3-9：使用 merge 对多条轴进行跨时间合并](/diagrams/timeline-3-9.png)

> **提示**：以上示例是为了演示时间轴的 `fill`、`retain` 和 `collect` 等基础概念。如果你的目标是搭建多轮对话应用，可以组合使用 `@chronoai/toolkit/llm` 中的 `LlmFeature` 与 `@chronoai/toolkit/history` 中的 `HistoryFeature`，它们共同提供了消息历史收集和流式 LLM 调用能力，无需手动维护。

## 小结

| API / 概念 | 作用 |
| --- | --- |
| `agent.advance()` | 推进到下一个时间点 |
| `agent.rewind(to?)` | 倒退时间并**永久丢弃**后续帧 |
| `agent.seek(to)` | 移动时间指针，**不丢弃**任何数据 |
| `agent.current` | 当前时间点序号 |
| `agent.read(ref, at?)` | 读取指定时间点的帧 |
| `fill: 'none'` | 没有写入就返回 null |
| `fill: 'hold'` | 没有写入就保持上一帧 |
| `retain` | 控制保留多少历史帧 |
| `agent.collect(options)` | 批量收集多个时间点的值 |

## 下一步

上一章提到 `fill` 还支持更高级的补间策略（如 `reactionFrame()`、`lazyFrame()`、`intervalFill()` 和 `customFill()`）。[第 4 章：自动派生](./04-auto-derive.md) 将为您揭开最强大的反应帧的完整用法，让你学会如何使用有向无环图实现级联数据更新。
