// ─── ChronoAI CLI — Manifest Validator ───────────────────────────────────────
//
// 验证 manifest JSON 的结构合法性（不执行）
// 用于 chronoai validate 命令

import type { ChronoAIManifest, ManifestFeature, ManifestTimeline, ManifestAutoLink, ManifestCommand } from './types.js';

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationWarning[];
}

export interface ValidationError {
  path: string;
  message: string;
}

export interface ValidationWarning {
  path: string;
  message: string;
}

/**
 * 验证 manifest 对象的结构。
 */
export function validateManifest(raw: unknown): ValidationResult {
  const errors: ValidationError[] = [];
  const warnings: ValidationWarning[] = [];

  if (typeof raw !== 'object' || raw === null) {
    return { valid: false, errors: [{ path: '$', message: 'Manifest must be an object' }], warnings };
  }

  const manifest = raw as Record<string, unknown>;

  // ── 顶层字段 ─────────────────────────────────────
  if (manifest['$schema'] !== 'chronoai-manifest/v1') {
    errors.push({ path: '$.$schema', message: `Expected "chronoai-manifest/v1", got "${manifest['$schema']}"` });
  }

  if (typeof manifest['version'] !== 'number') {
    errors.push({ path: '$.version', message: 'version must be a number' });
  }

  if (!Array.isArray(manifest['features'])) {
    errors.push({ path: '$.features', message: 'features must be an array' });
    return { valid: errors.length === 0, errors, warnings };
  }

  // ── Feature 列表 ──────────────────────────────────
  const allTimelineNames = new Set<string>();
  const allFragmentIds = new Set<string>();

  for (const [fi, feat] of (manifest['features'] as unknown[]).entries()) {
    validateFeature(feat, `$.features[${fi}]`, errors, warnings, allTimelineNames);
  }

  // ── Fragments ──────────────────────────────────
  if (manifest['fragments'] !== undefined) {
    if (!Array.isArray(manifest['fragments'])) {
      errors.push({ path: '$.fragments', message: 'fragments must be an array' });
    } else {
      for (const [idx, frag] of (manifest['fragments'] as unknown[]).entries()) {
        validateFragment(frag, `$.fragments[${idx}]`, errors, allFragmentIds);
      }
    }
  }

  // ── Adapters ──────────────────────────────────
  if (manifest['adapters'] !== undefined && !Array.isArray(manifest['adapters'])) {
    errors.push({ path: '$.adapters', message: 'adapters must be an array' });
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ── Private Validators ────────────────────────────────────────────────────────

function validateFeature(
  feat: unknown,
  path: string,
  errors: ValidationError[],
  warnings: ValidationWarning[],
  allTimelineNames: Set<string>
): void {
  if (typeof feat !== 'object' || feat === null) {
    errors.push({ path, message: 'Feature must be an object' });
    return;
  }

  const f = feat as Record<string, unknown>;

  if (typeof f['name'] !== 'string' || !f['name']) {
    errors.push({ path: `${path}.name`, message: 'Feature name must be a non-empty string' });
  }

  if (f['timelines'] !== undefined) {
    if (!Array.isArray(f['timelines'])) {
      errors.push({ path: `${path}.timelines`, message: 'timelines must be an array' });
    } else {
      for (const [ti, tl] of (f['timelines'] as unknown[]).entries()) {
        validateTimeline(tl, `${path}.timelines[${ti}]`, errors, allTimelineNames);
      }
    }
  }

  if (f['autoLinks'] !== undefined) {
    if (!Array.isArray(f['autoLinks'])) {
      errors.push({ path: `${path}.autoLinks`, message: 'autoLinks must be an array' });
    } else {
      for (const [di, d] of (f['autoLinks'] as unknown[]).entries()) {
        validateAutoLink(d, `${path}.autoLinks[${di}]`, errors);
      }
    }
  }

  if (f['reactions'] !== undefined) {
    if (!Array.isArray(f['reactions'])) {
      errors.push({ path: `${path}.reactions`, message: 'reactions must be an array' });
    } else {
      for (const [ri, rx] of (f['reactions'] as unknown[]).entries()) {
        validateReaction(rx, `${path}.reactions[${ri}]`, errors);
      }
    }
  }
}

function validateTimeline(
  tl: unknown,
  path: string,
  errors: ValidationError[],
  allTimelineNames: Set<string>
): void {
  if (typeof tl !== 'object' || tl === null) {
    errors.push({ path, message: 'Timeline must be an object' });
    return;
  }

  const t = tl as Record<string, unknown>;

  if (typeof t['name'] !== 'string' || !t['name']) {
    errors.push({ path: `${path}.name`, message: 'Timeline name must be a non-empty string' });
    return;
  }

  if (allTimelineNames.has(t['name'] as string)) {
    errors.push({ path: `${path}.name`, message: `Duplicate timeline name: "${t['name']}"` });
  }
  allTimelineNames.add(t['name'] as string);

  if (t['fill'] !== undefined) {
    validateFill(t['fill'], `${path}.fill`, errors);
  }
}

function validateFill(fill: unknown, path: string, errors: ValidationError[]): void {
  if (typeof fill !== 'object' || fill === null) {
    errors.push({ path, message: 'fill must be an object (auto, static, or CodeStub)' });
    return;
  }

  const f = fill as Record<string, unknown>;

  // CodeStub
  if (f['kind'] === 'function') {
    if (typeof f['ref'] !== 'string') {
      errors.push({ path: `${path}.ref`, message: 'CodeStub must have a string ref' });
    }
    if (f['serializable'] !== false) {
      errors.push({ path: `${path}.serializable`, message: 'CodeStub serializable must be false' });
    }
    return;
  }

  if (f['kind'] === 'auto') {
    if (!Array.isArray(f['triggers']) || (f['triggers'] as unknown[]).length === 0) {
      errors.push({ path: `${path}.triggers`, message: 'auto fill must have non-empty triggers array' });
    }
    if (f['compute'] === undefined) {
      errors.push({ path: `${path}.compute`, message: 'auto fill must have a compute field' });
    }
    return;
  }

  if (f['kind'] === 'static') {
    if (!('value' in f)) {
      errors.push({ path: `${path}.value`, message: 'static fill must have a value field' });
    }
    return;
  }

  errors.push({ path: `${path}.kind`, message: `Unknown fill kind: "${f['kind']}"` });
}

function validateAutoLink(d: unknown, path: string, errors: ValidationError[]): void {
  if (typeof d !== 'object' || d === null) {
    errors.push({ path, message: 'AutoLink must be an object' });
    return;
  }

  const autoLink = d as Record<string, unknown>;

  if (!Array.isArray(autoLink['triggers']) || (autoLink['triggers'] as unknown[]).length === 0) {
    errors.push({ path: `${path}.triggers`, message: 'AutoLink must have non-empty triggers array' });
  }

  if (autoLink['compute'] === undefined) {
    errors.push({ path: `${path}.compute`, message: 'AutoLink must have a compute field' });
  }
}

function validateReaction(rx: unknown, path: string, errors: ValidationError[]): void {
  if (typeof rx !== 'object' || rx === null) {
    errors.push({ path, message: 'Reaction must be an object' });
    return;
  }

  const reaction = rx as Record<string, unknown>;

  if (reaction['watch'] !== undefined && (!Array.isArray(reaction['watch']) || (reaction['watch'] as unknown[]).length === 0)) {
    errors.push({ path: `${path}.watch`, message: 'Reaction watch, if provided, must be a non-empty array' });
  }

  if (reaction['plan'] === undefined) {
    errors.push({ path: `${path}.plan`, message: 'Reaction must have a plan field' });
  }
}

function validateFragment(frag: unknown, path: string, errors: ValidationError[], idSet: Set<string>): void {
  if (typeof frag !== 'object' || frag === null) {
    errors.push({ path, message: 'Fragment must be an object' });
    return;
  }

  const f = frag as Record<string, unknown>;

  if (typeof f['id'] !== 'string' || !f['id']) {
    errors.push({ path: `${path}.id`, message: 'Fragment id must be a non-empty string' });
    return;
  }

  if (idSet.has(f['id'] as string)) {
    errors.push({ path: `${path}.id`, message: `Duplicate fragment id: "${f['id']}"` });
  }
  idSet.add(f['id'] as string);

  if (typeof f['feature'] !== 'string') {
    errors.push({ path: `${path}.feature`, message: 'Fragment must have a feature field' });
  }

  if (f['content'] === undefined) {
    errors.push({ path: `${path}.content`, message: 'Fragment must have a content field' });
  }
}
