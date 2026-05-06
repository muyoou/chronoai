# 第 9 章：实时渲染

> **前置阅读**：[第 4 章：自动派生](./04-auto-derive.md)、[第 7 章：Feature 模块化](./07-features.md)

前面章节里，我们一直在 Node.js 侧操作时间轴。但 AI 应用最终需要把结果呈现给用户——通常是一段实时更新的网页。

本章展示一条完整链路：**对象时间轴 → 自动派生 HTML → 挂载到 DOM**，让浏览器页面随着时间轴数据的变化自动刷新。

## 场景

假设你有一条 `weather` 时间轴，每轮对话后写入一个结构化的天气对象：

**示例 9-1**
```ts
interface WeatherData {
  city: string;
  temp: number;
  condition: string;
}
```

你希望：
1. 每当 `weather` 写入新值，自动派生出一段 HTML 字符串
2. 这段 HTML 实时渲染到页面上的 `#weather-card` 元素中

## 第一步：定义对象时间轴与 HTML 派生

用 `reactionFrame()` 将 `weather` 对象映射为 `weather-html` 字符串：

**示例 9-2**
```ts
import { Agent, reactionFrame } from 'chronoai';

interface WeatherData {
  city: string;
  temp: number;
  condition: string;
}

const agent = new Agent();

// 源：结构化的天气数据
const weather = agent.defineTimeline<WeatherData>({ name: 'weather' });

// 派生：自动将对象渲染为 HTML 片段
agent.defineTimeline<string>({
  name: 'weather-html',
  fill: reactionFrame({
    triggers: { weather },
    compute({ weather }) {
      const data = weather?.value;
      if (!data) return undefined;

      return `
        <div class="weather-card">
          <h2>${data.city}</h2>
          <span class="temp">${data.temp}°C</span>
          <span class="condition">${data.condition}</span>
        </div>
      `.trim();
    },
  }),
});
```

到这一步，`weather-html` 时间轴已经会随着 `weather` 的写入自动产出 HTML 字符串了。

## 第二步：用 DomMountFeature 挂载到 DOM

`@chronoai/toolkit/dom-mount` 提供的 `DomMountFeature` 负责最后一公里——把时间轴的字符串值写入真实的 DOM 元素：

**示例 9-3**
```ts
import { DomMountFeature } from '@chronoai/toolkit/dom-mount';

agent.use(DomMountFeature, {
  mounts: [
    { source: 'weather-html', target: '#weather-card' },
  ],
});

agent.initialize();
```

现在，整条链路就绑好了：

**示例 9-4**
```
weather（对象）→ reactionFrame → weather-html（字符串）→ DomMountFeature → #weather-card（DOM）
```

页面上只需一个空容器即可：

**示例 9-5**
```html
<div id="weather-card"></div>
```

## 第三步：写入数据，页面自动更新

**示例 9-6**
```ts
// 第一轮
agent.write('weather', { city: '北京', temp: 22, condition: '晴' });
// → #weather-card 立即渲染出北京的天气卡片

// 下一轮对话
agent.advance();
agent.write('weather', { city: '上海', temp: 18, condition: '多云' });
// → #weather-card 自动刷新为上海的天气卡片
```

你无需手动操作 DOM，引擎的传播链会从 `write()` 一路驱动到页面更新。

## DomMountFeature 配置详解

### mount 条目

每个 mount 条目将一条源时间轴绑定到一个 DOM 元素：

**示例 9-7**
```ts
interface DomMountEntry {
  /** 源时间轴名称 */
  source: string;
  /** 挂载目标：CSS 选择器、HTMLElement 或工厂函数 */
  target: string | HTMLElement | (() => HTMLElement | null);
  /** 写入模式，默认 'html' */
  mode?: 'html' | 'text' | 'append' | ((el: HTMLElement, value: string) => void);
  /** 是否监听流式帧更新，默认 true */
  streaming?: boolean;
}
```

### 写入模式

| 模式 | 行为 | 适用场景 |
|---|---|---|
| `'html'` | `el.innerHTML = value` | 结构化 HTML 渲染（默认） |
| `'text'` | `el.textContent = value` | 纯文本展示，自动转义 HTML |
| `'append'` | `el.insertAdjacentHTML('beforeend', value)` | 聊天气泡逐条追加 |
| `function` | `(el, value) => void` | 完全自定义写入逻辑 |

### 多条时间轴同时挂载

一次 `use()` 即可绑定多个时间轴到不同的 DOM 元素：

**示例 9-8**
```ts
agent.use(DomMountFeature, {
  mounts: [
    { source: 'weather-html',  target: '#weather-card' },
    { source: 'ai-response',   target: '#chat-output', mode: 'append' },
    { source: 'debug-log',     target: '#debug',       mode: 'text' },
  ],
});
```

### 流式更新

默认情况下 `streaming` 为 `true`——当源时间轴处于流式写入（如接收 LLM 的逐 token 输出）时，DOM 会随每个流式帧实时更新，而不是等到帧 commit 后才渲染。

如果你只关心最终结果，可以关闭流式：

**示例 9-9**
```ts
{ source: 'summary', target: '#summary', streaming: false }
```

## 完整示例

将上面所有部分组合在一起：

**示例 9-10**
```ts
import { Agent, reactionFrame } from 'chronoai';
import { DomMountFeature } from '@chronoai/toolkit/dom-mount';

// ── 类型 ──
interface WeatherData {
  city: string;
  temp: number;
  condition: string;
}

// ── Agent 设置 ──
const agent = new Agent();

const weather = agent.defineTimeline<WeatherData>({ name: 'weather' });

agent.defineTimeline<string>({
  name: 'weather-html',
  fill: reactionFrame({
    triggers: { weather },
    compute({ weather }) {
      const data = weather?.value;
      if (!data) return undefined;
      return `
        <div class="weather-card">
          <h2>${data.city}</h2>
          <span class="temp">${data.temp}°C</span>
          <span class="condition">${data.condition}</span>
        </div>
      `.trim();
    },
  }),
});

agent.use(DomMountFeature, {
  mounts: [
    { source: 'weather-html', target: '#weather-card' },
  ],
});

agent.initialize();

// ── 模拟数据写入 ──
agent.write('weather', { city: '北京', temp: 22, condition: '晴' });
// 页面 #weather-card 立即显示北京天气

agent.advance();
agent.write('weather', { city: '上海', temp: 18, condition: '多云' });
// 页面 #weather-card 自动切换为上海天气
```

## 小结

| 概念 | 作用 |
| --- | --- |
| `reactionFrame()` | 将对象时间轴自动派生为 HTML 字符串 |
| `DomMountFeature` | 监听字符串时间轴，实时写入 DOM 元素 |
| `mode` | 控制写入方式：覆盖、纯文本、追加、自定义 |
| `streaming` | 是否在流式写入过程中实时刷新 DOM |

核心思路是**数据到视图的单向流**：

**示例 9-11**
```
对象时间轴 → reactionFrame(渲染为 HTML) → DomMountFeature(写入 DOM)
```

这让你的渲染逻辑和业务逻辑完全分离——业务层只管往时间轴写对象，渲染层通过声明式的派生和挂载自动完成剩下的一切。

## 下一步

[第 10 章：流式写入](./10-streaming.md) — 揭示打字机效果背后的引擎机制与 `stream()` 钩子。
