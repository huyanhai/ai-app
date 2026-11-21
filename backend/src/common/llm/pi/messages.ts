import type {
  AssistantMessage,
  Context,
  ImageContent,
  Message as PiMessage,
  TextContent,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai' with { 'resolution-mode': 'require' };

export type ContentBlock = {
  type: string;
  text?: string;
  image_url?: string | { url: string };
  [key: string]: any;
};

export type MessageContent = string | ContentBlock[];

const textOf = (content: MessageContent | unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (
        part?.type === 'text' ||
        part?.type === 'input_text' ||
        part?.type === 'output_text'
      ) {
        return part.text ?? '';
      }
      return '';
    })
    .join('');
};

export class BaseMessage {
  readonly text: string;

  constructor(
    public content: MessageContent,
    public readonly type: string,
  ) {
    this.text = textOf(content);
  }

  getType() {
    return this.type;
  }
}

export class SystemMessage extends BaseMessage {
  constructor(content: MessageContent) {
    super(content, 'system');
  }
}

export class HumanMessage extends BaseMessage {
  constructor(content: MessageContent | { content: MessageContent }) {
    super(
      typeof content === 'object' &&
        !Array.isArray(content) &&
        'content' in content
        ? content.content
        : (content as MessageContent),
      'human',
    );
  }
}

export class AIMessage extends BaseMessage {
  constructor(content: MessageContent | { content: MessageContent }) {
    super(
      typeof content === 'object' &&
        !Array.isArray(content) &&
        'content' in content
        ? content.content
        : (content as MessageContent),
      'ai',
    );
  }
}

export type MessageInput =
  | string
  | BaseMessage
  | {
      role: string;
      content: MessageContent;
      [key: string]: any;
    };

const dataImage = (source: string): ImageContent | undefined => {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(source);
  return match
    ? { type: 'image', mimeType: match[1], data: match[2] }
    : undefined;
};

export const toPiImageContent = async (
  source: string,
): Promise<ImageContent> => {
  const embedded = dataImage(source);
  if (embedded) return embedded;
  const response = await fetch(source);
  if (!response.ok) throw new Error(`参考图片读取失败（${response.status}）`);
  return {
    type: 'image',
    mimeType:
      response.headers.get('content-type')?.split(';')[0] || 'image/png',
    data: Buffer.from(await response.arrayBuffer()).toString('base64'),
  };
};

const userContent = async (
  content: MessageContent,
): Promise<(TextContent | ImageContent)[]> => {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  const parts: (TextContent | ImageContent)[] = [];
  for (const part of content) {
    if (
      part.type === 'text' ||
      part.type === 'input_text' ||
      part.type === 'output_text'
    ) {
      parts.push({ type: 'text', text: part.text ?? '' });
    } else if (part.type === 'image' && part.data && part.mimeType) {
      parts.push({ type: 'image', data: part.data, mimeType: part.mimeType });
    } else if (part.type === 'image_url' || part.type === 'input_image') {
      const source =
        typeof part.image_url === 'string'
          ? part.image_url
          : part.image_url?.url;
      if (source) parts.push(await toPiImageContent(source));
    }
  }
  return parts;
};

const roleOf = (message: MessageInput) =>
  message instanceof BaseMessage
    ? message.type
    : typeof message === 'object' && 'role' in message
      ? message.role
      : '';

export const toPiContext = async (
  input: MessageInput | MessageInput[],
): Promise<Context> => {
  const values = Array.isArray(input) ? input : [input];
  const systemPrompt: string[] = [];
  const messages: PiMessage[] = [];
  for (const value of values) {
    if (typeof value === 'string') {
      messages.push({
        role: 'user',
        content: [{ type: 'text', text: value }],
        timestamp: Date.now(),
      });
      continue;
    }
    const role = roleOf(value);
    if (role === 'system') {
      systemPrompt.push(textOf(value.content));
    } else if (role === 'human' || role === 'user') {
      const message: UserMessage = {
        role: 'user',
        content: await userContent(value.content),
        timestamp: Date.now(),
      };
      messages.push(message);
    } else if (role === 'ai' || role === 'assistant') {
      const content = await userContent(value.content);
      messages.push({
        role: 'assistant',
        content: content.filter((part) => part.type === 'text'),
        api: 'openai-completions',
        provider: 'custom',
        model: '',
        stopReason: 'stop',
        timestamp: Date.now(),
      } as AssistantMessage);
    } else if (role === 'tool' || role === 'toolResult') {
      messages.push(value as unknown as ToolResultMessage);
    }
  }
  return { systemPrompt: systemPrompt.filter(Boolean).join('\n\n'), messages };
};

const legacyContent = (content: unknown): MessageContent => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((part): ContentBlock[] => {
    if (part?.type === 'text') return [{ type: 'text', text: part.text ?? '' }];
    if (part?.type === 'image') {
      return [
        {
          type: 'image_url',
          image_url: { url: `data:${part.mimeType};base64,${part.data}` },
        },
      ];
    }
    return [];
  });
};

export const fromPiMessages = (messages: PiMessage[]) =>
  messages.map((message) => {
    if (message.role === 'assistant')
      return new AIMessage(legacyContent(message.content));
    if (message.role === 'user')
      return new HumanMessage(legacyContent(message.content));
    if (message.role === 'toolResult') {
      return {
        type: 'tool',
        role: 'tool',
        content: legacyContent(message.content),
        getType: () => 'tool',
      };
    }
    return new SystemMessage(legacyContent(message.content));
  });
