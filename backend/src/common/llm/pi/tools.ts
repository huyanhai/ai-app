import type {
  AgentTool,
  AgentToolResult,
} from '@earendil-works/pi-agent-core' with { 'resolution-mode': 'require' };
import type { TextContent } from '@earendil-works/pi-ai' with {
  'resolution-mode': 'require',
};
import { exec } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import * as z from 'zod';
import { toPiImageContent } from './messages';

const execAsync = promisify(exec);

type LegacyToolConfig = {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
};

const resultContent = async (
  result: any,
): Promise<AgentToolResult['content']> => {
  const source = result?.content ?? result;
  if (typeof source === 'string') return [{ type: 'text', text: source }];
  if (!Array.isArray(source)) {
    return [{ type: 'text', text: JSON.stringify(source ?? null) }];
  }
  const content: AgentToolResult['content'] = [];
  for (const part of source) {
    if (typeof part === 'string') {
      content.push({ type: 'text', text: part });
    } else if (part?.type === 'text' || part?.text) {
      content.push({ type: 'text', text: part.text ?? '' });
    } else if (part?.image) {
      content.push(await toPiImageContent(part.image));
    } else if (part?.type === 'image_url') {
      const source =
        typeof part.image_url === 'string'
          ? part.image_url
          : part.image_url?.url;
      if (source) content.push(await toPiImageContent(source));
    }
  }
  return content.length
    ? content
    : [{ type: 'text', text: JSON.stringify(result ?? null) }];
};

export const tool = (
  func: (args: any) => Promise<unknown> | unknown,
  config: LegacyToolConfig,
): AgentTool & { invoke: (args: any) => Promise<unknown> } => {
  const invoke = async (args: any) => func(config.schema.parse(args));
  return {
    name: config.name,
    label: config.name,
    description: config.description,
    parameters: (() => {
      const schema = z.toJSONSchema(config.schema) as Record<string, unknown>;
      delete schema.$schema;
      return schema as AgentTool['parameters'];
    })(),
    invoke,
    execute: async (_toolCallId, params) => {
      const result = await invoke(params);
      return {
        content: await resultContent(result),
        details: result as AgentToolResult['details'],
      };
    },
  };
};

export type AnySubAgent = {
  name: string;
  description: string;
  systemPrompt: string;
  runnable: {
    invoke: (input: any) => Promise<any>;
  };
  tools?: AgentTool[];
};

export const createShellTool = () =>
  tool(
    async ({ command, timeout }: { command: string; timeout?: number }) => {
      const { stdout, stderr } = await execAsync(command, {
        cwd: process.cwd(),
        timeout: Math.min(Number(timeout) || 120_000, 120_000),
        maxBuffer: 4 * 1024 * 1024,
      });
      return (
        [stdout, stderr].filter(Boolean).join('\n') || '命令执行完成，无输出'
      );
    },
    {
      name: 'shell',
      description:
        '在当前后端工作目录执行 shell 命令，可读取技能文件或运行技能脚本。',
      schema: z.object({
        command: z.string(),
        timeout: z.number().optional(),
      }),
    },
  );

const defaultSkillIds = [
  'animated-visual-comedy',
  'classical-poetry-live-action',
  'elicitation-skill',
  'short-drama-assets',
  'short-drama-develop',
  'short-drama-image-prompts',
  'short-drama-storyboard',
  'short-drama-video-prompts',
  'short-drama-write',
  'storyboard',
  'web-search',
  'workflow',
];
const skillIdPattern = /^[a-z0-9][a-z0-9-]*$/i;

const skillRoot = () =>
  [
    resolve(__dirname, '../skills'),
    resolve(__dirname, '../../../src/common/llm/skills'),
  ].find((path) => existsSync(path)) || resolve(__dirname, '../skills');

const availableSkillIds = (skillIds?: string[]) => {
  const root = skillRoot();
  return (skillIds?.length ? skillIds : defaultSkillIds).filter(
    (id) =>
      skillIdPattern.test(id) &&
      existsSync(resolve(root, id, 'SKILL.md')),
  );
};

export const createSkillReadTool = (skillIds?: string[]) => {
  const allowed = new Set(availableSkillIds(skillIds));
  const root = skillRoot();
  return tool(
    ({ skill_id }: { skill_id: string }) => {
      if (!allowed.has(skill_id)) throw new Error('技能不存在或不可用');
      try {
        return readFileSync(resolve(root, skill_id, 'SKILL.md'), 'utf8');
      } catch {
        throw new Error('技能文件不可用');
      }
    },
    {
      name: 'read_skill',
      description: '读取一个已列出的技能 SKILL.md 文件。',
      schema: z.object({ skill_id: z.string() }),
    },
  );
};

export const skillCatalog = (skillIds?: string[]) => {
  const root = skillRoot();
  const ids = availableSkillIds(skillIds);
  return ids
    .map((id) => {
      const path = resolve(root, id, 'SKILL.md');
      try {
        const source = readFileSync(path, 'utf8');
        const description =
          /^description:\s*(.+)$/m.exec(source)?.[1]?.trim() || '';
        return `- ${id}: ${description}（使用 read_skill 读取完整技能）`;
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join('\n');
};

export const textResult = (content: TextContent[]) =>
  content.map((part) => part.text).join('');
