const unavailable = () => {
  throw new Error(
    'Pi runtime is not available in Jest; mock createChatModel or createAgentWithModel.',
  );
};

class Agent {
  constructor() {
    unavailable();
  }
}

const api = () => ({
  stream: unavailable,
  streamSimple: unavailable,
});

module.exports = {
  Agent,
  openAICompletionsApi: api,
  openAIResponsesApi: api,
  parseStreamingJson: JSON.parse,
};
