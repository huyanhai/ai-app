import { ChatModelOptions, PiChatModel, RuntimeModel } from './pi/model';

export type { ChatModelOptions, RuntimeModel } from './pi/model';
export { PiChatModel } from './pi/model';
export {
  AIMessage,
  BaseMessage,
  ContentBlock,
  HumanMessage,
  MessageContent,
  MessageInput,
  SystemMessage,
} from './pi/messages';
export { AnySubAgent, createShellTool, tool } from './pi/tools';
export {
  createAgent,
  createDeepAgent,
  DeepAgent,
  PiAgentRunner,
} from './pi/agent';

export const createChatModel = (
  model: RuntimeModel,
  options: ChatModelOptions = {},
) => new PiChatModel(model, options);
