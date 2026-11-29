import type { AgentReply, Conversation, ConversationProgress, ConversationSummary, ProviderConnection, ProviderModel, ProviderProfile, Settings } from './types';
export interface HomeAgentBridge {
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<Settings>;
  testProvider(profile: ProviderProfile): Promise<string>;
  listModels(connection: ProviderConnection): Promise<ProviderModel[]>;
  listConversations(): Promise<ConversationSummary[]>;
  createConversation(): Promise<Conversation>;
  getConversation(id: string): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  sendMessage(message: string, conversationId: string): Promise<AgentReply>;
  selectLocation(id: string, conversationId: string): Promise<AgentReply>;
  refreshWeather(conversationId: string): Promise<AgentReply>;
  cancel(conversationId: string): Promise<void>;
  onProgress(listener: (progress: ConversationProgress) => void): () => void;
}
declare global { interface Window { homeAgent: HomeAgentBridge } }
