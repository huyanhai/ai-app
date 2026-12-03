/// <reference types="jest" />
import { createGenImageTool, genImage } from './gen-image';

describe('genImage', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects with the upstream error message', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      json: jest.fn().mockResolvedValue({
        error: { message: 'image model unavailable' },
      }),
    } as unknown as Response);

    await expect(
      genImage({
        message: [{ type: 'text', text: 'a cat' }],
        config: { ratio: '1:1' },
        runtimeModel: {
          id: 'model-config-id',
          provider: 'test-provider',
          baseURL: 'https://example.com',
          apiKey: 'test-key',
          modelId: 'image-model',
          params: '{}',
        },
      }),
    ).rejects.toThrow('image model unavailable');
  });

  it('sends the source image to the edits endpoint in edit mode', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        blob: jest.fn().mockResolvedValue(new Blob(['image'])),
      } as unknown as Response)
      .mockResolvedValueOnce({
        json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
      } as unknown as Response);

    await genImage({
      message: [
        { type: 'image_url', image_url: 'source.png' },
        { type: 'text', text: 'improve the marked area' },
      ],
      config: { ratio: '1:1', edit: true },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('https://example.com/images/edits');
    expect(fetchMock.mock.calls[1][1]?.body).toBeInstanceOf(FormData);
    expect((fetchMock.mock.calls[1][1]?.body as FormData).get('size')).toBe(
      '1024x1024',
    );
    expect(fetchMock.mock.calls[2][0]).toBe('result.png');
  });

  it('sends the configured portrait size to the generations endpoint', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
    } as unknown as Response);

    await genImage({
      message: [{ type: 'text', text: 'a full-body character' }],
      config: { ratio: '3:4' },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    const init = fetchMock.mock.calls[0][1];
    expect(JSON.parse(init?.body as string).size).toBe('1152x1536');
  });

  it('fills the requested image count when the provider returns fewer images than requested', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        json: async () => ({ data: [{ url: 'first.png' }] }),
      } as Response)
      .mockResolvedValueOnce({
        json: async () => ({ data: [{ url: 'second.png' }] }),
      } as Response)
      .mockResolvedValueOnce({
        json: async () => ({ data: [{ url: 'third.png' }] }),
      } as Response)
      .mockResolvedValueOnce({
        json: async () => ({ data: [{ url: 'fourth.png' }] }),
      } as Response);

    const result = await genImage({
      message: [{ type: 'text', text: 'a cat' }],
      config: { ratio: '', count: 4 },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    expect(result.content).toEqual([
      { image: 'first.png' },
      { image: 'second.png' },
      { image: 'third.png' },
      { image: 'fourth.png' },
    ]);
    expect(
      fetchMock.mock.calls.map(
        ([, init]) => JSON.parse(init?.body as string).n,
      ),
    ).toEqual([4, 1, 1, 1]);
  });

  it('applies the configured resolution while preserving the aspect ratio', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
    } as unknown as Response);

    await genImage({
      message: [{ type: 'text', text: 'a full-body character' }],
      config: { ratio: '3:4', resolution: '2K' },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    const init = fetchMock.mock.calls[0][1];
    expect(JSON.parse(init?.body as string).size).toBe('1536x2048');
  });

  it('uses the image runtime and requests a 3:2 image from the agent tool', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
    } as unknown as Response);
    const imageRuntime = jest.fn().mockResolvedValue({
      id: 'image-config-id',
      provider: 'test-provider',
      baseURL: 'https://images.example/v1',
      apiKey: 'image-key',
      modelId: 'image-model',
      params: '{}',
    });

    await createGenImageTool(imageRuntime).invoke({ prompt: 'a character' });

    expect(imageRuntime).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://images.example/v1/images/generations',
    );
    expect(
      JSON.parse(fetchMock.mock.calls[0][1]?.body as string),
    ).toMatchObject({
      model: 'image-model',
      size: '1536x1024',
    });
  });

  it('sets a landscape output size for outpainting', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        blob: jest.fn().mockResolvedValue(new Blob(['image'])),
      } as unknown as Response)
      .mockResolvedValueOnce({
        json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
      } as unknown as Response);

    await genImage({
      message: [
        { type: 'image_url', image_url: 'source.png' },
        { type: 'text', text: 'extend the scene' },
      ],
      config: { ratio: '16:9', edit: true, outpaint: true },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    const form = fetchMock.mock.calls[1][1]?.body as FormData;
    expect(form.get('size')).toBe('1536x1024');
  });

  it('uses the reference image and landscape size for presets', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        blob: jest.fn().mockResolvedValue(new Blob(['image'])),
      } as unknown as Response)
      .mockResolvedValueOnce({
        json: jest.fn().mockResolvedValue({ data: [{ url: 'result.png' }] }),
      } as unknown as Response);

    await genImage({
      message: [
        { type: 'image_url', image_url: 'source.png' },
        { type: 'text', text: 'create a character three-view' },
      ],
      config: { ratio: '16:9', edit: true, preset: 'character-three-view' },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    expect(fetchMock.mock.calls[1][0]).toBe('https://example.com/images/edits');
    const form = fetchMock.mock.calls[1][1]?.body as FormData;
    expect(form.get('image')).toBeInstanceOf(Blob);
    expect(form.get('size')).toBe('1536x864');
    expect(form.get('prompt')).toContain('[图片1]');
  });

  it('uploads repeated inline references once and reuses the same image number', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (url) => {
        if (String(url).endsWith('/images/edits')) {
          return {
            json: async () => ({ data: [{ url: 'result.png' }] }),
          } as Response;
        }
        return {
          ok: true,
          blob: async () => new Blob(['reference']),
        } as Response;
      });
    await genImage({
      message: [
        { type: 'text', text: '企鹅身份：' },
        { type: 'image_url', image_url: 'penguin.png' },
        { type: 'text', text: '北极熊身份：' },
        { type: 'image_url', image_url: 'bear.png' },
        { type: 'text', text: '企鹅爬树：' },
        { type: 'image_url', image_url: { url: 'penguin.png' } },
      ],
      config: { ratio: '16:9', edit: true },
      runtimeModel: {
        id: 'image',
        provider: 'test',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });
    const request = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/images/edits'),
    );
    const form = request[1].body as FormData;
    expect(form.getAll('image')).toHaveLength(2);
    const prompt = String(form.get('prompt'));
    expect(prompt.match(/\[图片1\]/g)).toHaveLength(2);
    expect(prompt.match(/\[图片2\]/g)).toHaveLength(1);
    expect(prompt).not.toContain('[图片3]');
  });

  it.each(['sequence', 'shot'] as const)(
    'applies %s draft rules after all conflicting text and style inputs',
    async (previzScope) => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
        json: async () => ({ data: [{ url: 'result.png' }] }),
      } as Response);
      await genImage({
        message: [{ type: 'text', text: '保持参考图3D彩色风格' }],
        textList: [
          {
            action: '剧本',
            action_input: '企鹅和北极熊争椰子',
            supplementary: { style: '彩色水彩', ratio: '16:9' },
          },
        ],
        config: { ratio: '16:9', previzScope },
        runtimeModel: {
          id: 'image',
          provider: 'test',
          baseURL: 'https://example.com',
          apiKey: 'test-key',
          modelId: 'image-model',
          params: '{}',
        },
      });
      const prompt = JSON.parse(
        fetchMock.mock.calls[0][1].body as string,
      ).prompt;
      expect(prompt.indexOf('草稿阶段统一要求')).toBeGreaterThan(
        prompt.indexOf('彩色水彩'),
      );
      expect(prompt).toContain('禁止彩色');
      expect(prompt).toContain('不得互换物种');
      expect(prompt).toContain(
        previzScope === 'sequence' ? '每格只选择一个关键瞬间' : '本镜头2×2四格',
      );
    },
  );

  it('retries when the generated image does not match the configured ratio', async () => {
    const png = (width: number, height: number) => {
      const buffer = Buffer.alloc(24);
      buffer.write('PNG', 1);
      buffer.writeUInt32BE(width, 16);
      buffer.writeUInt32BE(height, 20);
      return buffer;
    };
    const generated = (url: string) =>
      ({
        json: jest.fn().mockResolvedValue({ data: [{ url }] }),
      }) as unknown as Response;
    const image = (buffer: Buffer) =>
      ({
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: jest.fn().mockResolvedValue(buffer.buffer),
      }) as unknown as Response;
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(generated('portrait.png'))
      .mockResolvedValueOnce(image(png(1024, 1536)))
      .mockResolvedValueOnce(generated('landscape.png'))
      .mockResolvedValueOnce(image(png(1536, 864)));

    const result = await genImage({
      message: [{ type: 'text', text: 'a tall palm tree' }],
      config: { ratio: '16:9' },
      runtimeModel: {
        id: 'model-config-id',
        provider: 'test-provider',
        baseURL: 'https://example.com',
        apiKey: 'test-key',
        modelId: 'image-model',
        params: '{}',
      },
    });

    expect(result.content).toEqual([{ image: 'landscape.png' }]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const call of [fetchMock.mock.calls[0], fetchMock.mock.calls[2]]) {
      const body = JSON.parse(call[1]?.body as string);
      expect(body.size).toBe('1536x864');
      expect(body.prompt).toContain('必须严格采用 16:9');
    }
  });
});
