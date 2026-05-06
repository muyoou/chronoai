# 第 10 章：流式写入 (Streaming)

在使用 LLM 生成的场景下，"打字机效果"是产品的标准配置。由于 ChronoAI 的核心是基于时间轴与 DAG（有向无环图）状态机，在处理高频、细碎的 Token 流式下发时，如果每一字都触发全局重新计算，性能会完全崩溃。

因此，ChronoAI 从引擎内核层面专门设计了**流式帧机制**，并在引擎层与渲染层（`dom-mount`）之间提供了桥梁。本章将为你揭示其运作原理。

## 流式写入的两阶段： feed() vs commit()

首先必须明确：**在处理流式输出时，绝不应该用 `agent.write` 逐字写入！**

假设一个 LLM 回复有 200 个 token，如果使用 `write()` 去更新，每次不仅会生成一个全新的最终帧，还将触发 200 次完整的 DAG 传播计算，极大地浪费资源。

为了解决这个问题，引擎提供了一个专门的机制 `stream()`，它会返回一个 `KeyframeStreamer` 以进行两阶段流操作：

**示例 10-1**
```ts
// 创建一个 streamer，它开始占用该时间点的流式状态
const writer = agent.stream<string>('ai-response');

writer.feed("你");     // 仅更新帧的中间状态，不触发 DAG 传播
writer.feed("你好");    // 同上，覆盖当前值
writer.feed("你好！");  // 同上

writer.commit("你好！"); // 结束流式，帧正式结算转正，触发全局 DAG 传播
```

如果网络报错或请求被取消，你可以调用 `writer.abort()`，此时这个流式帧会被销毁且当做未发生过。

## status: 'streaming' 机制

深入到核心层，`feed()` 和 `commit()` 是通过帧上的隐含内置属性 `status` 来区分的。

一个帧有两个 `status` 状态区间：
1. **`streaming`（流式中）**：当处在这个状态时，系统将其视为“未准备好”。
2. **`settled`（已结算）**：正式完成的普通帧。正常的 `agent.write()` 产生的也是全 `settled` 帧。

让我们仔细看看针对同一个目标，二者的天壤之别：

| 特性 / 动作 | `status: 'streaming'` (`feed`驱动) | `status: 'settled'` (`commit`发生) |
|---|---|---|
| **DAG 自动派生重算** | ❌ **不触发**（默认静默） | ✅ **触发计算** (`reactionFrame`开始级联) |
| **声明了 `streaming` 选项的 `reactionFrame`** | ✅ **实时执行 compute** | ✅ 同样执行 |
| **`read()` / `collect()` 读取** | ❌ 视为空帧，返回 `null` 或前一帧值 | ✅ 可正常读取 |
| **常规的 `useObserver` 监听** | ❌ 忽略 | ✅ 收到通知 |
| **带 `{ streaming: true }` 的监听**| ✅ 收到实时通知 | ✅ 收到通知 |

由此可见：**流式帧在完成前，对整个引擎的逻辑推导树默认静默——但你可以在 `reactionFrame` 上选择性地打破这道屏障。**

## 怎样监听流式更新？

为了实现前端的打字机，我们需要捕获这些 `status: 'streaming'` 状态下的更新。

这就是 `useObserver` 的 `streaming` 选项发挥作用的地方：

**示例 10-2**
```ts
useObserver('ai-response', (frame) => {
  // feed() 每次传入新内容时都会进入这里
  // 最后的 commit() 也会触发这里一次
  console.log('当前打字机内容:', frame.value);
}, {
  streaming: true // 👈 关键配置：允许接收未结算的处于流过程中的更新
});
```

内置的 `@chronoai/toolkit/dom` 模块正是得益于它。`DomMountFeature` 默认开启了 `streaming: true`，因此绑定的 DOM 会随着 `feed()` 的每次调用实时更新到页面上，一旦完成 `commit()` 发出，最后再进行一次完整刷新。

## 使用场景辨析

那么，如果你**必须**对某些中间状态的数据进行处理或展示，应当怎么写呢？

**场景 1：如果我的下游推导极其繁重（比如又要调 API 查重或对长句分词归类）**

> 请使用 `reactionFrame`。它本身就会忽略所有 `.feed()`。它会自动只在你 `commit()` 后执行一次。引擎已经帮你屏蔽了所有的杂音。

**场景 2：我有一个下游的时间轴，非常轻量（比如计算字数、做简单的 HTML 格式化），我希望它也跟随着每 token 实时流式更新！**

> 直接给 `reactionFrame` 加上 `streaming: true` 即可，引擎会在每次 `feed()` 时同步执行 `compute`，将结果以 `status: 'streaming'` 写入下游时间轴：
>
> **示例 10-3**
> ```ts
> defineTimeline({
>   name: 'ai-word-count',
>   fill: reactionFrame({
>     triggers: { response: tl.aiResponse },
>     compute: ({ response }) => (response?.value ?? '').length,
>     streaming: true,  // 👈 每次 feed() 都实时重算
>   }),
> });
> ```
>
> 如果上游 `feed()` 频率太高、想做节流，可以改为 `streaming: { every: 5 }`，表示每 5 次 feed 才触发一次 compute：
>
> **示例 10-4**
> ```ts
> reactionFrame({
>   triggers: { response: tl.aiResponse },
>   compute: ({ response }) => parseMarkdown(response?.value ?? ''),
>   streaming: { every: 5 },  // 👈 每 5 个 token 更新一次，减少渲染压力
> })
> ```
>
> > **注意**：`streaming` 模式下 `compute` 必须是**同步函数**，异步函数会被自动跳过。此外结果帧同样带有 `status: 'streaming'` 标记，直到上游 `commit()` 后经由正常 DAG 传播才会最终结算。

**场景 3：我必须完全手动控制（例如需要同时驱动多个下游时间轴）**

> 此时可退回到 `useObserver` 方式，显式监听并手动写入：
> **示例 10-5**
> ```ts
> useObserver('ai-response', (frame) => {
>   const text = frame.value ?? '';
>   agent.write('ai-word-count', text.length);
>   agent.write('ai-preview', toHtml(text));
> }, { streaming: true });
> ```

## LLM Toolkit 原生支持

在大多情况下，你不需要手动去接触底层的 `stream()` 和 `feed()`。

当你使用 `@chronoai/toolkit/llm` 中的 `LlmCallFeature` 时，它处理 `fetch` 和 SSE（Server-Sent Events）时，内部就是利用了这一整套逻辑：解析到每一个 token -> 调用 `writer.feed()` -> SSE 传输完成并且连接关闭 -> 调用 `writer.commit()` -> 客户端或网络取消 -> 调用 `writer.abort()`。

一切都已经自然而然地接入了系统的体系流之中进行运转。

## 小结

| 类型 | 设计意图 | 下游 DAG 更新 | 适用场景 |
| --- | --- | --- | --- |
| `feed()` | "隐身"数据（默认） | ❌ 不触发 | UI 渲染，打字机实时展示 |
| `write()` 或 `commit()` | 正式数据 | ✅ 完整 DAG 结算 | 繁重的关联计算（调 API、分词等） |
| `reactionFrame` + `streaming: true` | 轻量实时下游 | ✅ 每次 feed 同步执行 compute | 字数统计、格式转换等轻量派生 |
| `reactionFrame` + `streaming: { every: N }` | 节流实时下游 | ✅ 每 N 次 feed 执行一次 | Markdown 渲染、高频防抖场景 |
| `feed()` 结合 `streaming` 监听器 | 手动多目标控制 | 通过 `agent.write` 手动驱动 | 需要同时写多个下游时间轴 |

## 下一步

到此为止，你已经掌握了 ChronoAI 的全栈基础知识，真正懂得了它是如何高性能渲染与流式联动的。[下一步：实战 - 构建 AI 聊天机器人](../advanced/05-building-chatbot.md)。