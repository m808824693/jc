import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';

/**
 * 数据加载：固定以仓库根下 data/ 为准（模块在 modules/profiles/）。
 */
const here = dirname(fileURLToPath(import.meta.url));

/** 仓库根 = modules/profiles → ../.. */
export const REPO_ROOT = join(here, '..', '..');

export const DATA_DIR = join(REPO_ROOT, 'data');

export function loadJson<T = unknown>(relativePath: string): T {
  const p = join(DATA_DIR, relativePath);
  return JSON.parse(readFileSync(p, 'utf-8')) as T;
}

export function profilePath(...parts: string[]): string {
  return join(DATA_DIR, 'profiles', ...parts);
}

export function loadProfileJson<T = unknown>(...parts: string[]): T {
  const p = profilePath(...parts);
  return JSON.parse(readFileSync(p, 'utf-8')) as T;
}

export function profileExists(...parts: string[]): boolean {
  return existsSync(profilePath(...parts));
}

export function identityPath(...parts: string[]): string {
  return join(DATA_DIR, 'identity', ...parts);
}
