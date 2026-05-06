// ─── ChronoAI Engine — Error Definitions ─────────────────────────────────────

export class EngineError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(`[${code}] ${message}`);
    this.name = 'EngineError';
  }
}

export class ManualWriteOnAutoTimelineError extends EngineError {
  constructor(timeline: string) {
    super(
      'MANUAL_WRITE_ON_AUTO_TIMELINE',
      `Cannot manually write keyframe to auto-computed timeline "${timeline}". Its value is fully managed by the auto rule.`
    );
  }
}

export class TimelineNotFoundError extends EngineError {
  constructor(name: string) {
    super('TIMELINE_NOT_FOUND', `Timeline "${name}" has not been declared.`);
  }
}

export class DAGCycleError extends EngineError {
  constructor(cycle: string[]) {
    super('DAG_CYCLE_DETECTED', `Cycle detected in dependency graph: ${cycle.join(' → ')}`);
  }
}

export class MultipleWriterConflictError extends EngineError {
  constructor(timeline: string, writers: string[]) {
    super(
      'MULTIPLE_WRITER_CONFLICT',
      `Timeline "${timeline}" has multiple writers with same priority: ${writers.join(', ')}`
    );
  }
}

export class FeatureDependencyCycleError extends EngineError {
  constructor(cycle: string[]) {
    super(
      'FEATURE_DEPENDENCY_CYCLE',
      `Feature dependency cycle detected: ${cycle.join(' → ')}`
    );
  }
}

export class PropagationAbortError extends EngineError {
  constructor(edgeId: string, cause: unknown) {
    super(
      'PROPAGATION_ABORT',
      `Propagation aborted at edge "${edgeId}": ${cause}`
    );
  }
}

export class StreamConflictError extends EngineError {
  constructor(timeline: string, at: number) {
    super(
      'STREAM_CONFLICT',
      `Timeline "${timeline}" at request #${at} already has an active streamer.`
    );
  }
}

export class WriteConflictError extends EngineError {
  constructor(timeline: string, at: number) {
    super(
      'WRITE_CONFLICT',
      `Write conflict detected on timeline "${timeline}" at request #${at}.`
    );
  }
}

export class PromptCompilationError extends EngineError {
  constructor(timeline: string, detail: string) {
    super(
      'PROMPT_COMPILATION',
      `Failed to compile prompt for timeline "${timeline}": ${detail}`
    );
  }
}

export class PromptEvaluationError extends EngineError {
  constructor(timeline: string, variable: string, detail: string) {
    super(
      'PROMPT_EVALUATION',
      `Failed to evaluate variable "${variable}" in prompt timeline "${timeline}": ${detail}`
    );
  }
}

export class DuplicatePromptFragmentError extends EngineError {
  constructor(id: string) {
    super(
      'DUPLICATE_PROMPT_FRAGMENT',
      `Prompt fragment "${id}" is already registered.`
    );
  }
}

export class PromptFragmentNotFoundError extends EngineError {
  constructor(id: string) {
    super(
      'PROMPT_FRAGMENT_NOT_FOUND',
      `Prompt fragment "${id}" not found in registry.`
    );
  }
}
