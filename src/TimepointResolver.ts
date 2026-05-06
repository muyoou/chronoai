// ─── ChronoAI Engine — Timepoint Resolver ────────────────────────────────────

import type { Timepoint } from './types.js';

export interface TimepointContext {
  current: number;
  latest: number;
  first: number;
}

/**
 * 将相对/符号时间点解析为绝对请求序号。
 * 存储层内部总是使用绝对数字。
 */
export function resolveTimepoint(tp: Timepoint | undefined, ctx: TimepointContext): number {
  if (tp === undefined || tp === 'current') return ctx.current;
  if (typeof tp === 'number') return tp;

  switch (tp) {
    case 'latest':
      return ctx.latest;
    case 'next':
      return ctx.current + 1;
    case 'prev':
      return Math.max(ctx.first, ctx.current - 1);
    case 'first':
      return ctx.first;
    default:
      break;
  }

  if (typeof tp === 'object') {
    if ('offset' in tp) return ctx.current + tp.offset;
    if ('request' in tp) return tp.request;
  }

  throw new Error(`Invalid timepoint: ${JSON.stringify(tp)}`);
}
