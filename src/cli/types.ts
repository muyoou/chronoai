// ─── ChronoAI CLI — Schema & Manifest Types ──────────────────────────────────
//
// Schema: 静态结构描述，供 VSCode 插件、可视化工具消费
// Manifest: 可执行声明（含 Expr 系统），可完全替代代码

// ═══════════════════════════════════════════════════
// SCHEMA (inspect 命令输出)
// ═══════════════════════════════════════════════════

export interface ChronoAISchema {
  $schema: 'chronoai-schema/v1';
  version: number;
  generatedAt: string;
  features: FeatureSchema[];
  timelines: Record<string, TimelineSchema>;
  fragments: Record<string, FragmentSchema>;
  autoLinks: AutoLinkSchema[];
  reactions: CommandSchema[];
  dag: DagSchema;
}

export interface FeatureSchema {
  name: string;
  /** 包命名空间（可选） */
  package?: string;
  /** 此 Feature 拥有（声明）的时间轴名 */
  ownedTimelines: string[];
  /** 此 Feature 引用（消费）的时间轴名 */
  refTimelines: string[];
  /** 此 Feature 声明的 autoLink 的 id 列表 */
  autoLinkIds: string[];
  /** 此 Feature 声明的 reaction 的 id 列表 */
  commandIds: string[];
  /** 此 Feature 声明的 fragment id 列表 */
  fragmentIds: string[];
  hooks: {
    onInitialize: boolean;
    onAdvance: boolean;
    onRewind: boolean;
  };
}

export interface TimelineSchema {
  name: string;
  ownerFeature: string;
  /** fill 策略类型 */
  fillStrategy: 'auto' | 'static' | 'none';
  /** 若 fill=auto，triggers 列表（时间轴名） */
  autoTriggers?: string[];
  /** 若 fill=static，静态值 */
  staticValue?: unknown;
  /** 'all' | number | undefined */
  retain: string;
  /** 是否为动态提示词时间轴（有 prompt 模板字符串） */
  isPrompt: boolean;
  /** prompt 模板字符串（若有） */
  promptTemplate?: string;
  defaultValue?: unknown;
  metadata?: Record<string, unknown>;
}

export interface FragmentSchema {
  id: string;
  ownerFeature: string;
  priority?: number;
  /** 标签列表（已规范化为 string[]） */
  tags: string[];
  /** 内容类型 */
  contentType: 'static' | 'dynamic';
}

export interface AutoLinkSchema {
  id: string;
  ownerFeature: string;
  /** 来源：auto（timeline 内联 fill=auto）或 global（useAutoLink 显式声明） */
  kind: 'auto' | 'global';
  triggers: string[];
  outputs: string[];
  priority?: number;
  when: 'has-function' | 'none';
  compute: 'has-function';
}

export interface CommandSchema {
  id: string;
  ownerFeature: string;
  watch?: string[];
  runAt: string;
  priority?: number;
  plan: 'has-function';
}

export interface DagSchema {
  /** 所有 DAG 边（autoLink 视角） */
  edges: DagEdge[];
  /** 拓扑排序后的 autoLink id 列表 */
  topologicalOrder: string[];
}

export interface DagEdge {
  from: string;      // 时间轴名（输入）
  to: string;        // 时间轴名（输出）
  via: string;       // autoLink id
  kind: 'auto' | 'global';
}

// ═══════════════════════════════════════════════════
// MANIFEST (export 命令输出)
// ═══════════════════════════════════════════════════

export interface ChronoAIManifest {
  $schema: 'chronoai-manifest/v1';
  version: number;
  generatedAt: string;
  features: ManifestFeature[];
  fragments?: ManifestFragment[];
  adapters?: ManifestAdapter[];
  env?: Record<string, ManifestEnvVar>;
}

export interface ManifestFeature {
  name: string;
  /** 包命名空间（可选） */
  package?: string;
  timelines?: ManifestTimeline[];
  autoLinks?: ManifestAutoLink[];
  reactions?: ManifestCommand[];
}

export interface ManifestTimeline {
  name: string;
  retain?: string;
  prompt?: boolean;
  defaultValue?: unknown;
  fill?: ManifestFill | CodeStub;
  metadata?: Record<string, unknown>;
}

export type ManifestFill =
  | { kind: 'auto'; triggers: string[]; compute: Expr | CodeStub; when?: Expr | CodeStub }
  | { kind: 'static'; value: unknown };

export interface ManifestAutoLink {
  id?: string;
  triggers: string[];
  to?: string[];
  priority?: number;
  when?: Expr | CodeStub;
  compute: Expr | CodeStub;
}

export interface ManifestCommand {
  id?: string;
  watch?: string[];
  runAt?: string;
  priority?: number;
  executor?: string;
  plan: Expr | CodeStub;
}

export interface ManifestFragment {
  id: string;
  feature: string;
  priority?: number;
  /** 标签列表（已规范化为 string[]） */
  tags: string[];
  content: string | Expr | CodeStub;
}

export interface ManifestAdapter {
  kind: string;
  type: string;
  options?: Record<string, unknown>;
}

export interface ManifestEnvVar {
  required?: boolean;
  description?: string;
  default?: string;
}

// ── Expr 表达式系统 ───────────────────────────────
// 纯 JSON，无 eval，白名单 transform

export type Expr =
  | ExprRead
  | ExprCollect
  | ExprTransform
  | ExprWhen
  | ExprArray
  | ExprObject
  | ExprSpread
  | ExprEnv
  | ExprLiteral;

export interface ExprRead {
  $read: string;
  at?: string;
}

export interface ExprCollect {
  $collect: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface ExprTransform {
  $transform: string;
  input: Expr;
  args?: unknown[];
}

export interface ExprWhen {
  $when: Expr;
  value: Expr;
  else?: Expr;
}

export interface ExprArray {
  $array: Expr[];
}

export interface ExprObject {
  $object: Record<string, Expr | unknown>;
}

export interface ExprSpread {
  $spread: Expr[];
}

export interface ExprEnv {
  $env: string;
  default?: string;
}

export interface ExprLiteral {
  $literal: unknown;
}

export interface CodeStub {
  kind: 'function';
  ref: string;    // e.g. "LLMCallFeature::autoLink/compute"
  serializable: false;
}

// ── Diff 结果 ─────────────────────────────────────

export interface ManifestDiff {
  added: string[];
  removed: string[];
  changed: ManifestFieldChange[];
}

export interface ManifestFieldChange {
  path: string;
  before: unknown;
  after: unknown;
}
