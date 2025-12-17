export interface Analytics {
  totalProjects: number;
  totalSessions: number;
  totalMessages: number;
  totalToolUses: number;
  modelUsage: Record<string, number>;
  dailyActivity: Record<string, number>;
  hourlyActivity: Record<string, number>;
  toolUsage: Record<string, number>;
  tokenStats: {
    totalInput: number;
    totalOutput: number;
    totalCacheRead: number;
  };
  dateRange: { start: string; end: string };
  totalCost: number;
  longestSession: number;
  lateNightSessions: number;
  weekendSessions: number;
  topProjects: Array<{ name: string; messages: number }>;
  mostActiveDay: { date: string; count: number };
  mostActiveHour: { hour: string; count: number };
  averageSessionLength: number;
  codingStreaks: number;
  source: "claude" | "opencode";
}

export interface ClaudeSessionMessage {
  type: "user" | "assistant" | "result";
  timestamp?: string;
  message?: {
    model?: string;
    content?: Array<{
      type: string;
      name?: string;
      text?: string;
    }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
}

export interface OpenCodeSession {
  id: string;
  version: string;
  projectID: string;
  directory: string;
  title: string;
  time: {
    created: number;
    updated: number;
  };
  summary?: {
    additions: number;
    deletions: number;
    files: number;
  };
}

export interface OpenCodeMessage {
  id: string;
  role: "user" | "assistant";
  sessionID: string;
  system?: string[];
  mode?: string;
  path?: { cwd: string; root: string };
  cost?: number;
  tokens?: {
    input: number;
    output: number;
    reasoning: number;
    cache: { read: number; write: number };
  };
  modelID?: string;
  providerID?: string;
  time: {
    created: number;
    completed?: number;
  };
}

export const PRICING = {
  input: 3.0,
  output: 15.0,
  cacheRead: 0.3,
  cacheWrite: 3.75,
};
