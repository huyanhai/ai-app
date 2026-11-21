const mockCreateDeepAgent = jest.fn((config) => config);
const mockCreateChatModel = jest.fn(() => ({}));
const mockCreateGenImageTool = jest.fn((runtime) => ({
  name: 'image',
  runtime,
}));
const mockCreateGenImageAgent = jest.fn((runtime, imageRuntime) => ({
  name: 'image-agent',
  runtime,
  imageRuntime,
}));

jest.mock('..', () => ({
  createChatModel: (...args) => mockCreateChatModel(...args),
}));
jest.mock('../pi/agent', () => ({
  createDeepAgent: (...args) => mockCreateDeepAgent(...args),
}));
jest.mock('../tools/gen-image', () => ({
  createGenImageTool: (...args) => mockCreateGenImageTool(...args),
}));
jest.mock('./gen-image', () => ({
  createGenImageAgent: (...args) => mockCreateGenImageAgent(...args),
}));
jest.mock('./gen-script', () => ({
  createGenScriptAgent: () => ({ name: 'script-agent' }),
}));
jest.mock('./read-image', () => ({
  createReadImageAgent: () => ({ name: 'read-image-agent' }),
}));

describe('createAgentWithModel', () => {
  it('uses the image runtime resolver for root and subagent generation tools', () => {
    const { createAgentWithModel } = require('./index');
    const chatRuntime = { modelId: 'chat-model' } as any;
    const imageRuntime = jest
      .fn()
      .mockResolvedValue({ modelId: 'image-model' });
    const rootTool = { name: 'image', runtime: imageRuntime };
    mockCreateGenImageTool.mockReturnValue(rootTool);

    const config = createAgentWithModel(chatRuntime, imageRuntime) as any;

    expect(mockCreateGenImageTool).toHaveBeenCalledWith(imageRuntime);
    expect(mockCreateGenImageAgent).toHaveBeenCalledWith(
      chatRuntime,
      imageRuntime,
    );
    expect(config.tools[0]).toBe(rootTool);
    expect(
      config.subagents.find((agent) => agent.name === 'image-agent'),
    ).toMatchObject({ imageRuntime });
  });
});
