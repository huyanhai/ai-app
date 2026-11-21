import { createChatModel } from '.';

const runtimeModel = {
  id: 'model-id',
  provider: 'openai',
  modelId: 'gpt-test',
  baseURL: 'https://example.com/v1',
  apiKey: 'secret',
};

describe('createChatModel', () => {
  it.each([
    ['{}', 'openai-completions'],
    ['{"api":"chat"}', 'openai-completions'],
    ['{"api":"responses"}', 'openai-responses'],
  ])('uses the configured text API for %s', (params, expected) => {
    const model = createChatModel({ ...runtimeModel, params });
    expect(model.definition.api).toBe(expected);
  });
});
