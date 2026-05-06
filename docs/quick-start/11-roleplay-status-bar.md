# 第 11 章：实战 —— 角色扮演与状态面板

本章将把前 10 章的知识综合运用，构建一个完整的角色扮演应用：玩家与 AI 扮演的精灵法师"艾拉"对话，每次回复在右侧更新实时角色状态面板（HP、情绪、魔法能量、所在地点）。

**本章用到的全部 Toolkit：**

| Toolkit | 作用 |
| --- | --- |
| `@chronoai/toolkit/llm` | 流式 LLM 调用 |
| `@chronoai/toolkit/history` | 多轮对话历史组装 |
| `@chronoai/toolkit/output-format` | 将输出格式约束注入 system prompt |
| `@chronoai/toolkit/output-parser` | 解析 AI 回复中的 XML 结构化数据 |
| `@chronoai/toolkit/data-render` | 将状态对象渲染为 HTML |
| `@chronoai/toolkit/dom-mount` | 将时间轴内容挂载到 DOM |

---

## 我们要构建的东西

**示例 11-1**
```
┌──────────────────────────────────┬──────────────────────┐
│            角色对话区              │       角色状态栏       │
│                                  │                      │
│  ┌────────────────────────────┐  │  hp       ████░░  85 │
│  │ 艾拉：                     │  │  mood     好奇        │
│  │ "旅行者，你来得正是时候，我  │  │  energy   ████░  78  │
│  │  正需要一双人类的眼睛来验证 │  │  location 魔法塔顶层   │
│  │  这个实验……"               │  │                      │
│  └────────────────────────────┘  └──────────────────────┘
│                                                          │
│  [ 生成中：<dialogue>艾拉轻 ... ]  ← 流式原始输出           │
│                                                          │
│  ┌──────────────────────┐  ┌──────┐                      │
│  │  输入框               │  │ 发送 │                      │
│  └──────────────────────┘  └──────┘                      │
└──────────────────────────────────────────────────────────┘
```

---

## 时间轴架构

**示例 11-2**
```
[用户输入]
roleplay/user-input
       │
       │  useCommand 读取，触发 LLM 调用
       ▼
history/messages ◄──── HistoryFeature 收集
       │                 (user-input + dialogue 两条时间轴)
       │
       ▼  LlmCall.plan(messages, target='roleplay/ai-raw')
roleplay/ai-raw  ← 流式写入（streaming 帧）
  │
  │  commit() 后，两个 OutputParserFeature 并行触发
  ├──────────────────────────────────┐
  ▼                                  ▼
output-parser/dialogue       output-parser/status
（string，retain: all）       （CharacterStatus）
  │                                  │
  │  HistoryFeature 收集             │  DataRenderFeature
  ▼                                  ▼
history/messages              data-render/status-html
  │                                  │
  └──────────────┬───────────────────┘
                 ▼
            DomMountFeature
         #dialogue-panel  +  #status-panel
```

---

## 第一步：设计 AI 的输出格式

我们让 AI 每次回复时输出两段 XML 标签：

**示例 11-3**
```xml
<dialogue>艾拉轻轻抬起头，银发随之飘动。"旅行者，你来得正是时候，
我正好需要一双人类的眼睛来验证这个实验。"</dialogue>
<status>{"hp": 92, "mood": "好奇", "energy": 78, "location": "魔法塔顶层实验室"}</status>
```

- `<dialogue>`：角色的台词，纯自然语言，交给对话区展示
- `<status>`：结构化 JSON，交给状态面板渲染

使用 XML 标签而非纯 JSON 包裹的原因：XML 标签是流式生成中最稳定的结构标记，模型不需要在开头就输出 `{`，更容易保持输出质量。

---

## 第二步：编写 RoleplayFeature

新建 `roleplay-feature.ts`：

**示例 11-4**
```ts
import {
  defineFeature,
  useTimeline,
  useCommand,
  usePromptFragment,
} from 'chronoai';
import { LlmCall } from '@chronoai/toolkit/llm';

// ── 类型定义 ─────────────────────────────────────────────────────────────────

interface CharacterStatus {
  hp: number;
  mood: string;
  energy: number;
  location: string;
}

// ── Feature ──────────────────────────────────────────────────────────────────

export const RoleplayFeature = defineFeature('roleplay', () => {

  // ── 时间轴声明 ──────────────────────────────────────────────────────────────

  const userInput = useTimeline<string>({ name: 'user-input' });

  // LlmFeature 流式写入目标；dialogue / status 由 OutputParserFeature 创建
  useTimeline<string>({ name: 'ai-raw', retain: 1 });

  // system prompt 由所有 tags: ['system'] 的 fragment 聚合而成
  const systemPrompt = useTimeline<string>({
    name: 'system-prompt',
    prompt: '{% select "system" sort="priority:desc" %}',
  });

  // ── 注入角色人设（进入 system prompt）────────────────────────────────────────

  usePromptFragment('roleplay.persona', {
    tags: ['system'],
    priority: 100,
    content: `你是艾拉，居住在迷雾山脉深处魔法塔中的精灵法师，性格温和却深藏智慧，拥有数百年修行经验。
你对人类既好奇又略带距离感。请始终保持角色状态，并根据对话内容合理更新自身状态数据。`,
  });

  // ── 注入输出格式说明（由 OutputFormatFeature 汇总并注入 system）──────────────

  usePromptFragment('roleplay.output-guide', {
    tags: ['output-guide'],
    priority: 80,
    content: `- \`<dialogue>\`（必填）：角色的回复台词，纯自然语言，不含 JSON
- \`<status>\`（必填）：角色当前状态的 JSON 对象，包含以下字段：
  - \`hp\`（number，0-100）：生命值，对话消耗少量能量时可减少
  - \`mood\`（string）：情绪状态，如"平静"、"好奇"、"警惕"、"高兴"
  - \`energy\`（number，0-100）：魔法能量，使用法术后降低
  - \`location\`（string）：当前所在地点`,
  });

  usePromptFragment('roleplay.output-example', {
    tags: ['output-example'],
    priority: 80,
    content: `<dialogue>艾拉轻轻抬起头，银发随之飘动。"旅行者，你来得正是时候，我正好需要一双人类的眼睛来验证这个实验。"</dialogue>
<status>{"hp": 92, "mood": "好奇", "energy": 78, "location": "魔法塔顶层实验室"}</status>`,
  });

  // ── 触发 LLM 调用的命令反应 ──────────────────────────────────────────────────

  useCommand('roleplay.send', {
    runAt: 'after-commit',
    when({ read }) {
      return read(userInput, 'current')?.value != null;
    },
    plan({ read }) {
      const system = read(systemPrompt, 'current')?.value ?? '';
      const history = (read('history/messages', 'current')?.value ?? []) as Array<{
        role: 'user' | 'assistant';
        content: string;
      }>;

      return LlmCall.plan({
        messages: [
          ...(system ? [{ role: 'system' as const, content: system }] : []),
          ...history,
        ],
        target: 'roleplay/ai-raw',
      });
    },
  });
});
```

**关键点解析：**

- `dialogue` 和 `status` 时间轴由 `OutputParserFeature` 在 `agent.use(...)` 时自动创建（前缀为 `output-parser/`），`RoleplayFeature` 无需手动声明，直接在配置中按名称引用即可。
- `output-parser/dialogue` 设置 `retain: 'all'` — 保留每一轮对话，`HistoryFeature` 才能收集到完整的 assistant 历史消息。
- `system-prompt` 使用 `{% select "system" %}` 模板 — 引擎会在运行时把所有 `tags: ['system']` 的 fragment（包括 `OutputFormatFeature` 汇总注入的格式说明）按优先级拼接成最终字符串。

---

## 第三步：接入全部 Toolkit

新建 `setup.ts`：

**示例 11-5**
```ts
import { Agent } from 'chronoai';
import { LlmFeature } from '@chronoai/toolkit/llm';
import { HistoryFeature } from '@chronoai/toolkit/history';
import { OutputFormatFeature } from '@chronoai/toolkit/output-format';
import {
  OutputParserFeature,
  xmlTag,
  trim,
} from '@chronoai/toolkit/output-parser';
import { DataRenderFeature } from '@chronoai/toolkit/data-render';
import { DomMountFeature } from '@chronoai/toolkit/dom-mount';
import { RoleplayFeature } from './roleplay-feature.js';

export const agent = new Agent();

// 1. 主 Feature：声明时间轴、注册命令、注入 prompt fragments
agent.use(RoleplayFeature);

// 2. LLM 调用引擎：注册 LlmCall 命令执行器，处理 SSE 流式解析
agent.use(LlmFeature, {
  apiKey: import.meta.env.VITE_API_KEY,
  model: 'gpt-4o',
  temperature: 0.85,
});

// 3. 多轮历史：收集 user-input 和 output-parser/dialogue 两条时间轴，组装为 messages 数组
agent.use(HistoryFeature, {
  sources: [
    { timeline: 'roleplay/user-input',    role: 'user' },
    { timeline: 'output-parser/dialogue', role: 'assistant' },
  ],
});

// 4. 输出格式汇总：把所有 output-guide / output-example fragments 注入 system prompt
agent.use(OutputFormatFeature);

// 5a. 输出解析（台词）：提取 <dialogue>，写入 output-parser/dialogue（保留全部历史）
agent.use(OutputParserFeature, {
  source:   'roleplay/ai-raw',
  timeline: 'dialogue',          // → output-parser/dialogue
  retain:   'all',
  pipeline: [xmlTag('dialogue'), trim()],
});

// 5b. 输出解析（状态）：提取 <status> 并解析为对象，写入 output-parser/status
agent.use(OutputParserFeature, {
  source:   'roleplay/ai-raw',
  timeline: 'status',            // → output-parser/status
  pipeline: [xmlTag('status')],
  transform: (text: string) => JSON.parse(text) as CharacterStatus,
});

// 6. 状态渲染：把 CharacterStatus 对象递归渲染为嵌套 HTML 列表
agent.use(DataRenderFeature, {
  source: 'output-parser/status',
  target: 'status-html',         // → data-render/status-html
});

// 7. DOM 挂载：将三条时间轴绑定到页面上的对应元素
agent.use(DomMountFeature, {
  mounts: [
    {
      // 流式生成时实时展示原始输出（streaming: true 监听 feed() 更新）
      source:    'roleplay/ai-raw',
      target:    '#generating-bar',
      mode:      'text',
      streaming: true,
    },
    {
      // commit 后展示解析完成的干净台词（默认 streaming: false）
      source: 'output-parser/dialogue',
      target: '#dialogue-panel',
      mode:   'text',
    },
    {
      // 状态面板：DataRenderFeature 生成的 HTML
      source: 'data-render/status-html',
      target: '#status-panel',
    },
  ],
});
```

**每个 Toolkit 的职责边界：**

**示例 11-6**
```
LlmFeature        ──► 知道怎么打电话给 OpenAI，不管业务逻辑
HistoryFeature    ──► 知道怎么攒历史，不管谁发消息
OutputFormatFeature ─► 知道怎么把格式说明塞进 system，不管格式内容是什么
OutputParserFeature ─► 知道怎么从文本里抠字段，不管字段含义
DataRenderFeature ──► 知道怎么把对象变成 HTML，不管是什么对象
DomMountFeature   ──► 知道怎么把值写进 DOM，不管值从哪里来
```

---

## 第四步：搭建前端页面

新建 `index.html`：

**示例 11-7**
```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>艾拉 · 角色扮演</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      display: grid;
      grid-template-columns: 1fr 260px;
      height: 100dvh;
      font-family: system-ui, sans-serif;
      background: #1a1a2e;
      color: #e0e0e0;
    }

    /* 左侧主区域 */
    main {
      display: flex;
      flex-direction: column;
      padding: 24px;
      gap: 16px;
    }

    #dialogue-panel {
      flex: 1;
      background: #16213e;
      border-radius: 12px;
      padding: 20px;
      font-size: 15px;
      line-height: 1.8;
      white-space: pre-wrap;
      overflow-y: auto;
      min-height: 0;
    }

    /* 流式原始输出条（生成中显示，完成后隐藏） */
    #generating-bar {
      background: #0f3460;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 12px;
      color: #a0c4ff;
      opacity: 0;
      max-height: 0;
      overflow: hidden;
      transition: opacity 0.3s, max-height 0.3s;
      white-space: pre-wrap;
      word-break: break-all;
    }
    #generating-bar.visible {
      opacity: 1;
      max-height: 80px;
    }

    #input-row {
      display: flex;
      gap: 10px;
    }

    #user-input {
      flex: 1;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1px solid #333;
      background: #16213e;
      color: inherit;
      font-size: 14px;
    }

    #send-btn {
      padding: 10px 20px;
      border-radius: 8px;
      border: none;
      background: #533483;
      color: #fff;
      cursor: pointer;
      font-size: 14px;
    }
    #send-btn:disabled { opacity: 0.5; cursor: not-allowed; }

    /* 右侧状态栏 */
    #status-panel {
      background: #16213e;
      border-left: 1px solid #333;
      padding: 20px;
      overflow-y: auto;
    }

    #status-panel ul {
      list-style: none;
      padding: 0;
    }
  </style>
</head>
<body>
  <main>
    <div id="dialogue-panel">（等待艾拉的回应……）</div>
    <div id="generating-bar"></div>
    <div id="input-row">
      <input id="user-input" type="text" placeholder="和艾拉说点什么……" />
      <button id="send-btn">发送</button>
    </div>
  </main>
  <aside id="status-panel"></aside>

  <script type="module" src="./main.ts"></script>
</body>
</html>
```

新建 `main.ts`：

**示例 11-8**
```ts
import { agent } from './setup.js';

const inputEl  = document.getElementById('user-input')    as HTMLInputElement;
const sendBtn  = document.getElementById('send-btn')      as HTMLButtonElement;
const genBar   = document.getElementById('generating-bar') as HTMLDivElement;

await agent.init();

// ── 发送消息 ──────────────────────────────────────────────────────────────────

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || sendBtn.disabled) return;

  inputEl.value   = '';
  sendBtn.disabled = true;
  genBar.classList.add('visible');

  // 写入用户输入时间轴，引擎自动触发 LLM 调用
  await agent.write('roleplay/user-input', text);
}

sendBtn.addEventListener('click', sendMessage);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// ── 生成结束时还原 UI ─────────────────────────────────────────────────────────

// 监听 dialogue 的结算帧（commit 后触发），表示本轮生成完成
agent.observeTimeline('output-parser/dialogue', () => {
  sendBtn.disabled = false;
  genBar.classList.remove('visible');
});
```

> `agent.write('roleplay/user-input', text)` 写入用户输入 → 引擎触发 DAG → `useCommand` 检测到新的 `user-input` → 调用 `LlmCall.plan` → `LlmFeature` 发起 HTTP 请求、流式写入 `roleplay/ai-raw` → commit 后 `OutputParserFeature` 解析 → `DataRenderFeature` 渲染 → `DomMountFeature` 更新 DOM。整个链路无需额外代码。

---

## 一次完整的请求生命周期

当玩家发送"告诉我你在研究什么"时：

**示例 11-9**
```
1. agent.write('roleplay/user-input', '告诉我你在研究什么')
   └─ settled 帧写入，触发 DAG 传播

2. useCommand 'roleplay.send' 的 when() 返回 true
   └─ plan() 读取 history/messages + system-prompt
   └─ 返回 LlmCall 命令单

3. LlmFeature 执行 LlmCall
   ├─ 创建 KeyframeStreamer，目标：roleplay/ai-raw
   ├─ 每收到一个 token → feed()
   │   └─ DomMountFeature 监听到 streaming 更新 → 写入 #generating-bar
   └─ SSE 结束 → commit()

4. commit() 触发完整 DAG 传播，两个 OutputParserFeature 的 reactionFrame 并行触发
   ├─ 管道 A：xmlTag('dialogue') + trim() → output-parser/dialogue
   │   └─ DomMountFeature 写入 #dialogue-panel
   └─ 管道 B：xmlTag('status') + transform(JSON.parse) → output-parser/status
       └─ DataRenderFeature 将 CharacterStatus 渲染为 HTML
          └─ data-render/status-html 更新
             └─ DomMountFeature 写入 #status-panel

5. output-parser/dialogue settled 帧触发 observeTimeline 回调
   └─ 前端：sendBtn 恢复、genBar 隐藏
   └─ HistoryFeature 的下一轮 compute 会将此帧纳入 history/messages
```

---

## 延伸：为对话区加打字机效果

目前对话区在 `commit()` 后才一次性显示，因为台词嵌套在 `<dialogue>` 标签内，流式阶段只有原始文本可读。

如果想要打字机效果，有两种方案：

**方案 A：生成阶段展示原始输出**  
直接把 `#generating-bar` 做大，让它替代对话区在生成期间充当"打字机"，commit 后再切换到 `#dialogue-panel` 展示干净台词。

**方案 B：用 `streaming: { every: N }` 实时提取台词**  
（参见第 10 章）定义一个带 `streaming: { every: 3 }` 的 `reactionFrame`，用正则从半完成的原始文本中尝试提取 `<dialogue>` 内容。由于 XML 标签在最后才关闭，实际效果是：生成后段开始出现打字机效果。这是一种折中方案，适合追求体验但不需要精确解析的场景。

**示例 11-10**
```ts
// 示例：每 3 次 feed 尝试提取 dialogue 的部分内容
useTimeline<string>({
  name: 'dialogue-streaming',
  retain: 1,
  fill: reactionFrame({
    triggers: { raw: useTimeline('roleplay/ai-raw') },
    streaming: { every: 3 },
    compute: ({ raw }) => {
      const text = raw?.value ?? '';
      // 已关闭标签：精确提取
      const closed = /<dialogue>([\s\S]*?)<\/dialogue>/i.exec(text);
      if (closed) return closed[1];
      // 未关闭：提取标签后的内容作为"正在打字"的占位
      const open = /<dialogue>([\s\S]*)$/i.exec(text);
      return open ? open[1] : undefined;
    },
  }),
});
```

---

## 小结

本章演示了一条"用户输入 → LLM 流式调用 → 结构化解析 → 状态渲染 → DOM 挂载"的完整 Toolkit 流水线。每个 Toolkit 都专注于自己的单一职责，通过时间轴互相传递数据，无需任何胶水代码。

| 步骤 | Toolkit | 输入时间轴 | 输出时间轴 |
| --- | --- | --- | --- |
| LLM 流式调用 | `LlmFeature` + `LlmCall` | `history/messages` | `roleplay/ai-raw` |
| 历史组装 | `HistoryFeature` | `user-input` + `output-parser/dialogue` | `history/messages` |
| 格式说明注入 | `OutputFormatFeature` | fragment（`output-guide`） | `roleplay/system-prompt` |
| 台词解析 | `OutputParserFeature` | `roleplay/ai-raw` | `output-parser/dialogue` |
| 状态解析 | `OutputParserFeature` | `roleplay/ai-raw` | `output-parser/status` |
| 状态 HTML 渲染 | `DataRenderFeature` | `output-parser/status` | `data-render/status-html` |
| DOM 挂载 | `DomMountFeature` | 多条时间轴 | DOM 元素 |

## 下一步

[查阅完整 Toolkit API 参考 →](../../toolkit/README.md)
