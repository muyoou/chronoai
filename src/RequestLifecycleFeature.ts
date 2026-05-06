// ─── ChronoAI Engine — RequestLifecycleFeature ───────────────────────────────
//
// 可选的内置 Feature，为引擎提供请求生命周期语义。
// 注册后自动维护 request-index、request-status、request-time、request-diagnostics 时间轴。
//
// 未注册时，引擎纯粹作为时间轴 + 传播引擎运行，不知道"请求"的概念。

import { defineFeature, useTimeline, useOnAdvance, useOnRewind } from './FeatureContext.js';
import type { RequestStatus, RequestTime } from './types.js';

/**
 * RequestLifecycleFeature — 请求生命周期管理
 *
 * 注册此 Feature 后：
 * - advance() 自动写入 request-status[current] = 'planned'、request-time[current].created
 * - rewind() 自动写入 request-status[current] = 'cancelled'
 * - write/execute 期间 Agent 自动推进 building → ready → calling → succeeded/failed
 *
 * 不注册时，以上时间轴不存在，引擎纯粹作为时间轴 + 指针控制引擎。
 */
export const RequestLifecycleFeature = defineFeature('request-lifecycle', () => {
  // ── 声明时间轴 ──────────────────────────────────────────────────────────

  useTimeline<number>({
    name: 'request-index',
    fill: 'hold',
    defaultValue: 0,
  });

  useTimeline<RequestStatus>({
    name: 'request-status',
  });

  useTimeline<RequestTime>({
    name: 'request-time',
  });

  useTimeline<unknown[]>({
    name: 'request-diagnostics',
  });

  // ── 额外推荐时间轴（标准但非强制，可由其他 Feature 声明） ───────────
  useTimeline<object>({
    name: 'request-meta',
    fill: 'hold',
  });

  // ── onAdvance：推进指针后写入 planned 状态 ─────────────────────────────

  useOnAdvance((requestIndex, write) => {
    write<number>('request-index', requestIndex, requestIndex);
    write<RequestStatus>('request-status', 'planned', requestIndex);
    write<RequestTime>('request-time', {
      created: Date.now(),
      buildStart: null,
      settled: null,
      callStart: null,
      callEnd: null,
    }, requestIndex);
  });

  // ── onRewind：回退时写入 cancelled 状态 ────────────────────────────────

  useOnRewind((requestIndex, write) => {
    write<RequestStatus>('request-status', 'cancelled', requestIndex);
  });
});
