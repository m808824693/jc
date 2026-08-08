/**
 * LLM / 工具契约：联赛与球队画像 JSON Schema（draft 2020-12）。
 * 优先读 data/profiles/scheme/（随包发布），回退 src/scheme 旁文件。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../load.js';

const here = dirname(fileURLToPath(import.meta.url));

function loadSchema(name: string): Record<string, unknown> {
  const candidates = [
    join(DATA_DIR, 'profiles', 'scheme', name),
    join(here, name), // modules/profiles/scheme/*.json
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown>;
    }
  }
  throw new Error(`Profile schema not found: ${name} (tried ${candidates.join('; ')})`);
}

/** 联赛画像 JSON Schema */
export const LeagueProfileSchema: Record<string, unknown> = loadSchema('league.profile.schema.json');

/** 球队画像 JSON Schema */
export const TeamProfileSchema: Record<string, unknown> = loadSchema('team.profile.schema.json');

/** 聚合：给 LLM tools / structured output 用 */
export const ProfileSchemas = {
  league: LeagueProfileSchema,
  team: TeamProfileSchema,
} as const;

export type ProfileSchemaKind = keyof typeof ProfileSchemas;

/** 取某一画像的 JSON Schema（可直接塞进 tool definition） */
export function getProfileJsonSchema(kind: ProfileSchemaKind): Record<string, unknown> {
  return ProfileSchemas[kind];
}

/** 导出全部 schema，便于一次注入 system prompt / tools 列表 */
export function listProfileJsonSchemas(): Array<{
  kind: ProfileSchemaKind;
  $id?: string;
  title?: string;
  description?: string;
  schema: Record<string, unknown>;
}> {
  return (Object.keys(ProfileSchemas) as ProfileSchemaKind[]).map((kind) => {
    const schema = ProfileSchemas[kind];
    return {
      kind,
      $id: schema.$id as string | undefined,
      title: schema.title as string | undefined,
      description: schema.description as string | undefined,
      schema,
    };
  });
}
