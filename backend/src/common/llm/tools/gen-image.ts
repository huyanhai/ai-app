import { StreamDto } from '@/modules/pipeline/dto/stream.dto';
import { ContentBlock } from '../pi/messages';
import { tool } from '../pi/tools';
import * as z from 'zod';
import { RuntimeModel } from '..';
import { imageDimensions } from '@/modules/agent-platform/image-dimensions';
import { previzImagePrompt } from '../prompts/storyboard-image';

const PRESET_SIZES: Record<string, string> = {
  '21:9': '1536x658',
  '16:9': '1536x864',
  '4:3': '1536x1152',
  '3:2': '1536x1024',
  '1:1': '1024x1024',
  '3:4': '1152x1536',
  '9:16': '864x1536',
};

const outputSize = (config?: StreamDto['config']) => {
  const base = PRESET_SIZES[config?.ratio ?? ''] || '1024x1024';
  const longSide =
    config?.resolution === '2K'
      ? 2048
      : config?.resolution === '4K'
        ? 4096
        : undefined;
  if (!longSide) return base;
  const [width, height] = base.split('x').map(Number);
  const scale = longSide / Math.max(width, height);
  return `${Math.round(width * scale)}x${Math.round(height * scale)}`;
};

const requestImages = async ({
  text,
  sourceImages,
  runtimeModel,
  config,
  count,
}: {
  text: string;
  sourceImages: string[];
  runtimeModel: RuntimeModel;
  config?: StreamDto['config'];
  count: number;
}) => {
  let response: Response;
  if (config?.edit && sourceImages.length > 0) {
    const form = new FormData();
    form.append('model', runtimeModel.modelId);
    form.append('prompt', text.trim());
    form.append('n', String(count));
    let size: string;
    if (config?.outpaint) {
      const [width, height] = (config.ratio || '1:1').split(':').map(Number);
      const ratio = width / height;
      size = ratio > 1 ? '1536x1024' : ratio < 1 ? '1024x1536' : '1024x1024';
    } else {
      size = outputSize(config);
    }
    console.log('image request', {
      endpoint: 'edits',
      model: runtimeModel.modelId,
      size,
      count,
    });
    form.append('size', size);
    for (const [index, sourceImage] of sourceImages.entries()) {
      const imageResponse = await fetch(sourceImage);
      if (!imageResponse.ok)
        throw new Error(`参考图片读取失败（${imageResponse.status}）`);
      form.append('image', await imageResponse.blob(), `image-${index}.png`);
    }
    response = await fetch(`${runtimeModel.baseURL}/images/edits`, {
      headers: { Authorization: `Bearer ${runtimeModel.apiKey}` },
      method: 'POST',
      body: form,
    });
  } else {
    const size = outputSize(config);
    console.log('image request', {
      endpoint: 'generations',
      model: runtimeModel.modelId,
      size,
      count,
    });
    response = await fetch(`${runtimeModel.baseURL}/images/generations`, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtimeModel.apiKey}`,
      },
      method: 'POST',
      body: JSON.stringify({
        model: runtimeModel.modelId,
        prompt: text.trim(),
        n: count,
        size,
      }),
    });
  }
  const data = await response.json();
  if (!Array.isArray(data?.data))
    throw new Error(data?.error?.message || data?.message || '图片生成失败');
  return data.data.map((item) => ({
    image: item.url || `data:image/png;base64,${item.b64_json}`,
  }));
};

const hasWrongRatio = async (image: string | undefined, ratio: string) => {
  if (!image) return false;
  try {
    const dataUrl = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(image);
    let buffer: Buffer;
    let mimeType: string;
    if (dataUrl) {
      mimeType = dataUrl[1];
      buffer = Buffer.from(dataUrl[2], 'base64');
    } else {
      const response = await fetch(image);
      if (!response.ok) return false;
      mimeType = response.headers.get('content-type')?.split(';')[0] || '';
      buffer = Buffer.from(await response.arrayBuffer());
    }
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    const { width, height } = imageDimensions(buffer, mimeType);
    const [expectedWidth, expectedHeight] = ratio.split(':').map(Number);
    if (!width || !height || !expectedWidth || !expectedHeight) return false;
    const expected = expectedWidth / expectedHeight;
    const wrong = Math.abs(width / height - expected) > expected * 0.02;
    if (wrong)
      console.warn('image ratio mismatch', {
        expected: ratio,
        actual: `${width}x${height}`,
      });
    return wrong;
  } catch {
    return false;
  }
};

export async function genImage({
  message,
  config,
  textList,
  runtimeModel,
}: StreamDto & { runtimeModel: RuntimeModel }) {
  let text = '';
  const imageIndexes = new Map<string, number>();
  const messages = [];
  message.forEach((item: ContentBlock) => {
    if (item.type === 'text') {
      text += `${item.text}\n`;
    }
    if (item.type === 'image_url') {
      const url =
        typeof item.image_url === 'string'
          ? item.image_url
          : item.image_url?.url;
      if (!url?.trim()) return;
      let index = imageIndexes.get(url);
      if (index === undefined) {
        index = imageIndexes.size + 1;
        imageIndexes.set(url, index);
        messages.push({ image: url });
      }
      text += `[图片${index}]`;
    }
  });

  if (textList) {
    textList.forEach((item) => {
      text += `${item.action_input}\n${item.supplementary.style}\n${config.ratio || item.supplementary.ratio}`;
    });
  }

  if (config?.ratio) {
    text += `输出图片必须严格采用 ${config.ratio} 画面比例，不得返回其他横向或纵向比例。\n`;
  }

  const previzPrompt = previzImagePrompt(config?.previzScope);
  if (previzPrompt) text += `\n\n${previzPrompt}\n`;

  messages.unshift({
    text,
  });

  console.log('messages', messages);
  try {
    const sourceImages = messages
      .filter((item) => 'image' in item)
      .map((item) => item.image as string);
    const requestedCount = Math.max(
      1,
      Math.min(8, Math.floor(config?.count || 1)),
    );
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const content = (
        await requestImages({
          text,
          sourceImages,
          runtimeModel,
          config,
          count: requestedCount,
        })
      ).slice(0, requestedCount);
      if (
        config?.ratio &&
        (await hasWrongRatio(content[0]?.image, config.ratio))
      ) {
        if (attempt === 0) continue;
        throw new Error(
          `图片生成接口两次返回了错误比例，请重试或更换模型（目标比例 ${config.ratio}）`,
        );
      }
      while (content.length < requestedCount) {
        const missing = requestedCount - content.length;
        const next = await requestImages({
          text,
          sourceImages,
          runtimeModel,
          config,
          count: 1,
        });
        if (!next.length)
          throw new Error(
            `图片生成接口只返回了 ${content.length}/${requestedCount} 张，请重试`,
          );
        content.push(...next.slice(0, missing));
      }
      return { content };
    }
    throw new Error('图片生成失败');
  } catch (error) {
    throw error;
  }
}

export const createGenImageTool = (
  runtimeModel: RuntimeModel | (() => Promise<RuntimeModel>),
): any =>
  tool(
    async ({ prompt }) => {
      return genImage({
        runtimeModel:
          typeof runtimeModel === 'function'
            ? await runtimeModel()
            : runtimeModel,
        message: [
          {
            type: 'text',
            text: prompt,
          },
        ],
        textList: [],
        config: {
          ratio: '3:2',
        },
      });
    },
    {
      name: '图片生成',
      description: '当用户需要生成图片的时候，使用此工具进行图片生成',
      schema: z.object({
        prompt: z.string().describe('生成图片的提示词'),
      }),
    },
  );
