export type UnitSystem = 'metric' | 'imperial';
export type WeatherIntent = 'current' | 'forecast' | 'rain';
export type DateRequest = { relative: number; absolute?: never } | { absolute: string; relative?: never };
export interface LocationCandidate {
  id: string; name: string; label: string; latitude: number; longitude: number;
  country: string; region: string; importance: number;
}
export interface SearchResult {
  status: 'resolved' | 'clarification_required' | 'not_found'; candidates: LocationCandidate[];
  resolutionId?: string; message?: string;
}
export interface ForecastDay {
  date: string; low: number | null; high: number | null; code: number | null;
  rainProbability: number | null; precipitation: number | null;
  sunrise: string | null; sunset: string | null;
}
export interface WeatherResult {
  id: string; location: LocationCandidate; timezone: string; requestedDate: string;
  retrievedAt: string; source: 'Open-Meteo'; unitSystem: UnitSystem;
  units: { temperature: string; wind: string; precipitation: string };
  current: { time: string; temperature: number; feelsLike: number | null; humidity: number | null; wind: number | null; precipitation: number | null; code: number | null };
  days: ForecastDay[];
}
export interface ProviderProfile {
  id: string; name: string; type: 'mistral' | 'custom'; baseURL: string; model: string;
  apiKey?: string; hasKey?: boolean;
}
export type ProviderConnection = Pick<ProviderProfile, 'id' | 'baseURL' | 'apiKey'>;
export interface ProviderModel { id: string; name?: string; supportsChat?: boolean; supportsTools?: boolean }
export interface Settings { providers: ProviderProfile[]; activeProviderId: string; units: UnitSystem; credentialStorage?: 'encrypted' | 'session' }
export type AgentReply =
  | { kind: 'weather'; text: string; result: WeatherResult; intent: WeatherIntent }
  | { kind: 'clarification'; text: string; candidates: LocationCandidate[] }
  | { kind: 'message'; text: string };
export interface AgentProgress { stage: 'resolving' | 'weather' | 'thinking'; detail: string }
export interface ConversationMessage {
  id: string; role: 'user' | 'assistant'; text: string;
  candidates?: LocationCandidate[]; error?: boolean; resultId?: string;
}
export interface Conversation {
  id: string; title: string; createdAt: string; updatedAt: string;
  messages: ConversationMessage[]; result: WeatherResult | null;
  pendingId?: string; intent?: WeatherIntent;
}
export type ConversationSummary = Pick<Conversation, 'id' | 'title' | 'createdAt' | 'updatedAt'> & { messageCount: number };
export type ConversationProgress = AgentProgress & { conversationId: string };
