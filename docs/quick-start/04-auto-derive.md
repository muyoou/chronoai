# 第 4 章：自动派生

上一章我们提到 `fill` 还支持 `reactionFrame()`——根据其他时间轴的值自动计算。现在就来揭开它的面纱。

本章将介绍 ChronoAI 的自动派生机制：
- **反应帧 (`reactionFrame`)**：内联在单条时间轴上，返回值即写入结果
- **全局自动链接 (`defineAutoLink`)**：独立声明，可通过 `set()` 同时写入多条时间轴

## reactionFrame()：自动派生

字面上理解，"反应帧"（Reaction Frame）指的是**不需要你去手动 `agent.write()`，而是由引擎帮你自动生成的帧**。

你可以非常直观地把它想象成 Excel 表格里的公式（比如 `C1 = A1 + B1`）：
1. 你需要指定**依赖项**（也就是"当谁发生变化时触发"，即 `triggers`）
2. 你需要提供**计算规则**（也就是"怎么算"，即 `compute`）

一旦你写入了它所依赖的基础数据，ChronoAI 引擎就会瞬间自动算出结果，并把这个结果当作一帧数据放入时间轴里。

**来看一个典型的 AI 场景**：大模型的回复往往包含大段发散的思考过程，而我们通常只关心它最终给出的特定结构化结论。通过 `reactionFrame()`，我们可以设置：每次收到大模型新回复（`ai-response`）时，自动提取出其中 `<summary>...</summary>` 标签内的数据，单独存放到一条 `summary` 时间轴里，供后续的特定逻辑使用。

在代码中，我们使用 `reactionFrame()` 函数来创建这个提取规则：

**示例 4-1**
```ts
import { Agent, reactionFrame } from 'chronoai';

const agent = new Agent();
const aiResponse = agent.defineTimeline<string>({ name: 'ai-response' });

// summary 会在 ai-response 变化时，自动提取出标签内的内容
agent.defineTimeline<string>({
  name: 'summary',
  fill: reactionFrame({
    triggers: { response: aiResponse },       // 对象形式：给依赖起个名字
    compute({ response }) {                   // 触发键直接在顶层解构
      const text = response?.value;
      if (!text) return undefined;            // 依赖不存在或为空时跳过
      
      // 用正则匹配 <summary>...</summary> 标签内容
      const match = text.match(/<summary>(.*?)<\/summary>/s);
      return match ? match[1].trim() : undefined;
    },
  }),
});

agent.initialize();

// 手动写入一段带有 summary 标签的 AI 回复，模拟实践中的AI回复
agent.write('ai-response', '这可以通过使用 reactionFrame() API 来实现。\n<summary>利用 reactionFrame() 实现自动派生</summary>');
console.log(agent.read('summary')?.value);   // → "利用 reactionFrame() 实现自动派生"

agent.advance();
agent.write('ai-response', '这段代码逻辑没有问题。\n<summary>代码检查通过</summary>');
console.log(agent.read('summary')?.value);   // → "代码检查通过"
```

![示例 4-1：使用 reactionFrame() 自动从 AI 回复中提取摘要](/diagrams/timeline-4-1.png)

你只需要写入 `ai-response`，引擎会自动触发 `compute` 函数，提取出 `summary` 并自动写入它的时间轴。

### reactionFrame() 的关键参数

| 参数 | 说明 |
| --- | --- |
| `triggers` | 依赖的时间轴，对象形式 `{ a: refA, b: refB }`。也支持指定读取时间点：`{ a: { timeline: refA, at: 'prev' } }` |
| `compute({ read, ...keys })` | 计算函数。触发键直接在顶层解构（如 `{ a, b }`）；`read()` 可手动读取其他任意时间轴 |

`compute` 返回 `undefined` 表示「没有有效结果」，引擎不会写入任何值。

默认情况下，每个触发键对应的帧读取 `current` 时间点。通过对象形式你可以让某个依赖固定读取其他位置：

**示例 4-2**
```ts
agent.defineTimeline<string>({
  name: 'diff',
  fill: reactionFrame({
    triggers: {
      current: aiResponse,                              // 读取当前时间点
      previous: { timeline: aiResponse, at: 'prev' },   // 读取上一个时间点
    },
    compute({ current, previous }) {
      const cur = current?.value;
      const prev = previous?.value;
      if (!cur) return undefined;
      return prev ? `变化：${prev} → ${cur}` : `首次：${cur}`;
    },
  }),
});
```

![示例 4-2：reactionFrame 依赖同一条时间轴的 current 和 prev 时间点](/diagrams/timeline-4-2.png)

### 限制反应帧的存储数量（maxFrames）

反应帧是由引擎自动生成的。当时间轴不断推进（`advance`）并触发重新计算时，时间轴上会积累大量的反应帧。不同于手动写入的关键帧，反应帧通常只是中间推导结果（例如解析后的 JSON、提取出的摘要等）。

如果你希望专门控制这些自动生成的中间状态的数量以节省内存，可以在 `reactionFrame()` 中设置 `maxFrames` 限制：

**示例 4-3**
```ts
agent.defineTimeline<string>({
  name: 'summary',
  fill: reactionFrame({
    triggers: { response: aiResponse },
    maxFrames: 5, // 这条时间轴上最多只保留最近 5 个反应帧
    compute({ response }) {
      // ...
    },
  }),
});
```

## 多依赖反应帧

一个反应帧可以依赖多条时间轴。以**文字 RPG 游戏**为例，我们可以依赖「世界状态」和「主角状态」将其组合成最终的提示词（Prompt），随后再根据提示词的内容检查它是否超长：

**示例 4-4**
```ts
import { Agent, reactionFrame } from 'chronoai';

const agent = new Agent();
const playerState = agent.defineTimeline<string>({ name: 'player-state' });
const worldState = agent.defineTimeline<string>({ name: 'world-state' });

// final-prompt 组合 prompt：依赖主角状态和世界状态
const finalPrompt = agent.defineTimeline<string>({
  name: 'final-prompt',
  fill: reactionFrame({
    triggers: { player: playerState, world: worldState },
    compute({ player, world }) {
      const p = player?.value;
      const w = world?.value ?? '世界很平静';
      if (!p) return undefined;
      return `【世界状态】：${w}\n【主角状态】：${p}`;
    },
  }),
});

// is-overflow 检查是否超长：依赖 final-prompt（链式 AutoLink）
const isOverflow = agent.defineTimeline<boolean>({
  name: 'is-overflow',
  fill: reactionFrame({
    triggers: { prompt: finalPrompt },
    compute({ prompt }) {
      const p = prompt?.value;
      if (!p) return undefined;
      return p.length > 2000; // 假设超过 2000 字符即为超长
    },
  }),
});

agent.initialize();

agent.write('world-state', '夜幕降临，有哥布林在游荡');
agent.write('player-state', '主角手持铁剑，生命值 80');

console.log(agent.read('final-prompt')?.value);     
// → "【世界状态】：夜幕降临，有哥布林在游荡\n【主角状态】：主角手持铁剑，生命值 80"
console.log(agent.read('is-overflow')?.value); 
// → false
```

反应帧可以**链式嵌套**——`is-overflow` 依赖 `final-prompt`，`final-prompt` 依赖 `player-state` 和 `world-state`。引擎会自动按正确的拓扑顺序执行。

### `deps` 与 `read()` 的区别

在 `compute` 函数中，你获取数据有两种主要方式，它们的核心区别在于**是否建立响应式依赖**：

- **触发键（`triggers` 中声明的键名）**：直接在 `compute` 参数中解构，如 `compute({ a, b })`。当这些时间轴的值发生变化时，引擎**会自动触发**当前的 `compute` 重新计算。它是组件主要的输入数据源。
- **`read()`**：允许你手动、随时读取任何其他时间轴的值。但需要注意，通过 `read()` 读取的数据**不会**被注册为触发器。它适用于读取“附加配置”或“辅助状态”，即你只关心它在计算那一刻的值，但不希望它的变化反向触发当前代码执行的情况。

**示例 4-5**
```ts
const maxLength = agent.defineTimeline<number>({ name: 'max-length' });

const isOverflow = agent.defineTimeline<boolean>({
  name: 'is-overflow',
  fill: reactionFrame({
    triggers: { prompt: finalPrompt }, // 只有 finalPrompt 变化才会触发计算
    compute({ prompt, read }) {
      const p = prompt?.value;
      if (!p) return undefined;
      
      // 使用 read() 读取配置值。即使 max-length 被修改了，
      // 也不会引起当前 is-overflow 时间轴的更新。
      const limit = read(maxLength)?.value ?? 2000;
      return p.length > limit;
    },
  }),
});
```

## useAutoLink：全局自动链接

`reactionFrame()` 内联在时间轴的 `fill` 里，一次只能写入**一条**时间轴。

有时候，一组输入需要同时驱动**多条**时间轴的更新——例如，当收到大模型的原始回复时，同时提取摘要、解析结构化数据、更新状态标记。这时可以用 `agent.defineAutoLink()`：

**示例 4-6**
```ts
import { Agent } from 'chronoai';

const agent = new Agent();

const aiResponse = agent.defineTimeline<string>({ name: 'ai-response' });
const summary    = agent.defineTimeline<string>({ name: 'summary' });
const wordCount  = agent.defineTimeline<number>({ name: 'word-count' });

// 一个 autoLink，同时写入两条时间轴
agent.defineAutoLink({
  triggers: [aiResponse],
  maxFrames: 10,   // 全局自动链接同样支持 maxFrames 控制生成帧的数量
  compute({ read, set }) {
    const text = read(aiResponse)?.value;
    if (!text) return;

    const match = text.match(/<summary>(.*?)<\/summary>/s);
    set(summary,   match ? match[1].trim() : '');
    set(wordCount, text.length);
  },
});

agent.initialize();

agent.write('ai-response', '详细分析……\n<summary>结论：方案可行</summary>');
console.log(agent.read('summary')?.value);    // → "结论：方案可行"
console.log(agent.read('word-count')?.value); // → 32（原始文本长度）
```

和 `reactionFrame()` 的核心区别是 `compute` 里用 **`set()`** 主动写入目标时间轴，而不是 `return` 一个值。这让一个 autoLink 可以写入任意多条时间轴。

### reactionFrame 与 useAutoLink 的选择

| | `reactionFrame()` | `agent.defineAutoLink()` |
|---|---|---|
| 声明位置 | 内联在 `fill:` 中 | `agent.defineAutoLink()` 独立调用 |
| 写入目标 | 只写入所在时间轴 | 通过 `set()` 写入任意多条 |
| 适用场景 | 1 对 1 的简单派生 | 1 对多的复杂派生 |

> **经验法则**：结果只写一条时间轴 → 用 `reactionFrame()`；需要同时更新多条时间轴 → 用 `agent.defineAutoLink()`。

## 主动触发更新：touch() 与 recalculate()

自动派生的触发条件是**依赖的时间轴发生值的“变化（写入）”**。但有时候，某条时间轴的值自身并没有发生改变，或者配置改变并没有被注册为触发器，却希望能**强制触发下游的重新计算和级联反应**。此时你可以使用 `touch()` 或 `recalculate()`。

### touch()：触碰上游时间轴

`touch()` 会在内部执行一次与之前相同值的虚拟“写入”，以此告知引擎这根时间轴“被触碰了”。**所有依赖它的下游**都会随之自动执行重算。

**示例 4-7**
```ts
// 假设 config 变了但它并非 trigger（用 read 读取的），你想让下游强刷一次。
// 你可以直接“触碰”一次 trigger 节点，来驱动往下的一整条网络流转。
agent.touch(aiResponse);

// 支持批量触发
agent.touch([timelineA, timelineB]);

// 支持第二个参数指定时间点（与 write / read 保持一致）
agent.touch(aiResponse, 'prev');           // 触碰上一个时间点
agent.touch(aiResponse, { offset: -2 });   // 触碰相对偏移 -2 的时间点
agent.touch(aiResponse, 3);               // 触碰绝对时间点 3
```

不指定时间点时默认触碰 `current`，与不传第二参数行为完全一致。

### recalculate()：重新计算下游结果

不同于 `touch` 会把某个节点所有的下游兄弟全刷一遍，如果你只想**精确重算某一条特定的反应帧/AutoLink**，应该使用 `agent.recalculate()`：

**示例 4-8**
```ts
// recalculate 只精确重算 summary 这一条规则
agent.recalculate('summary');
// 同样支持传入 TimelineRef
agent.recalculate(summaryRef);

// 支持第二个参数指定时间点（与 touch / write / read 保持一致）
agent.recalculate('summary', 'prev');         // 重算上一个时间点的值
agent.recalculate('summary', { offset: -2 }); // 重算相对偏移 -2 的时间点
agent.recalculate('summary', 3);             // 重算绝对时间点 3
```

`recalculate(ref)` 的实际工作流为：
1. 找到该时间轴绑定的 `reactionFrame` / `autoLink` 的 `compute` 函数。
2. **仅执行这一个 compute**，将结果重新写入。
3. 从该时间轴的输出开始向下游**正常级联**（如果 `summary` 还有自己的下游依赖，它们会被自动触发）。

这在你只想要精确渲染特定节点时非常高效。

### touch 与 recalculate 的主要区别

`touch()` 是推（Push）模式：触碰**触发源**，刷新包括兄弟在内的**所有下游**。
`recalculate()` 是拉（Pull）模式：对准特定的**派生结果**，**只刷新它自己**并继续级联。

**示例 4-9**
```ts
// 假设依赖图：aiResponse → [summary, wordCount, sentiment]

// touch 会导致 summary、wordCount、sentiment 三个下游统统重算一遍
agent.touch(aiResponse);

// recalculate 只重算 summary 这一个节点，wordCount 和 sentiment 则完全不受影响
agent.recalculate('summary');
```

## 小结

| API | 作用 |
| --- | --- |
| `reactionFrame({ triggers, compute })` | 创建反应帧规则（triggers 使用对象形式 `{ name: ref }`） |
| `agent.defineAutoLink({ triggers, compute })` | 声明全局自动链接，可通过 `set()` 写入多条时间轴 |
| `agent.touch(ref, at?)` | 触碰时间轴（值不变），强制触发所有下游重新计算 |
| `agent.recalculate(ref, at?)` | 精确重算该时间轴的反应帧，不牵连同层兄弟 |

## 下一步

反应帧在**写入时主动计算**。如果你需要**读取时按需计算**且不触发级联，可以接着看 [第 5 章：惰性帧](./05-lazy-frame.md)。

准备好了之后，继续 [第 6 章：命令系统](./06-reactions.md) 了解如何处理副作用。
