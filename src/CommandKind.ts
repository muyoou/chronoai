// ─── ChronoAI Engine — CommandKind ──────────────────────────────────────────

import type { CommandKind, CommandSheet } from './types.js';
import { uid } from './utils.js';

/**
 * 声明类型安全的命令种类。
 * kind 字符串只写一次，payload 类型在 plan → executor → observer 全链路推断。
 */
export function defineCommandKind<T>(kind: string): CommandKind<T> {
  return {
    kind,
    plan(payload: T): CommandSheet<T> {
      return {
        id: uid('cs'),
        kind,
        payload,
        status: 'pending',
      };
    },
  };
}
