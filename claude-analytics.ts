#!/usr/bin/env bun

import { readdir, readFile, stat, writeFile } from "fs/promises";
import { join, basename } from "path";

const CLAUDE_DIR = process.env.HOME + "/.claude";
const PROJECTS_DIR = join(CLAUDE_DIR, "projects");
const DEBUG_DIR = join(CLAUDE_DIR, "debug");

// pricing per 1M tokens (claude 3.5 sonnet estimate)
const PRICING = {
  input: 3.00,
  output: 15.00,
  cacheRead: 0.30,
  cacheWrite: 3.75,
};

interface ToolCall {
  name: string;
  id: string;
  input: Record<string, unknown>;
  startTime?: string;
  endTime?: string;
  duration?: number;
  result?: unknown;
  error?: string;
}

interface Step {
  index: number;
  type: "llm" | "tool";
  timestamp: string;
  model?: string;
  toolCalls?: ToolCall[];
  textContent?: string;
  tokens?: { input: number; output: number };
  duration?: number;
}

interface AgentRun {
  id: string;
  sessionId: string;
  projectId: string;
  startTime: string;
  endTime?: string;
  duration?: number;
  prompt?: string;
  response?: string;
  steps: Step[];
  totalTokens: { input: number; output: number; cached: number };
  cost: number;
  toolCallCount: number;
  model?: string;
  warnings: Warning[];
}

interface Warning {
  type: "loop" | "bad_args" | "hallucination" | "slow" | "error";
  message: string;
  stepIndex?: number;
  toolName?: string;
}

interface SessionMessage {
  type: "user" | "assistant" | "queue-operation" | "result";
  timestamp?: string;
  sessionId?: string;
  agentId?: string;
  parentAgentId?: string;
  message?: {
    id?: string;
    model?: string;
    content?: Array<{
      type: string;
      name?: string;
      id?: string;
      text?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      content?: string;
    }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
  cwd?: string;
  gitBranch?: string;
  version?: string;
}

interface Analytics {
  totalProjects: number;
  totalSessions: number;
  regularSessions: number;
  agentSessions: number;
  totalUserMessages: number;
  totalAssistantMessages: number;
  totalToolUses: number;
  modelUsage: Record<string, number>;
  dailyActivity: Record<string, number>;
  hourlyActivity: Record<string, number>;
  projectStats: Record<string, { sessions: number; messages: number }>;
  toolUsage: Record<string, number>;
  tokenStats: {
    totalInput: number;
    totalOutput: number;
    totalCacheRead: number;
    totalCacheCreation: number;
  };
  sessionLengths: number[];
  debugFileCount: number;
  dateRange: { start: string; end: string };
  totalCost: number;
  agentRuns: AgentRun[];
  warnings: Warning[];
}

async function getDirectories(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function getFiles(
  path: string,
  extension?: string
): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && (!extension || e.name.endsWith(extension)))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

async function parseJsonlFile(filePath: string): Promise<SessionMessage[]> {
  try {
    const content = await readFile(filePath, "utf-8");
    const lines = content.split("\n").filter((line) => line.trim());
    return lines.map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    }).filter(Boolean) as SessionMessage[];
  } catch {
    return [];
  }
}

function calculateCost(tokens: { input: number; output: number; cached: number; cacheWrite: number }): number {
  return (
    (tokens.input / 1_000_000) * PRICING.input +
    (tokens.output / 1_000_000) * PRICING.output +
    (tokens.cached / 1_000_000) * PRICING.cacheRead +
    (tokens.cacheWrite / 1_000_000) * PRICING.cacheWrite
  );
}

function detectWarnings(run: AgentRun): Warning[] {
  const warnings: Warning[] = [];
  
  // detect loops - same tool called 3+ times in a row with similar inputs
  const toolSequence: { name: string; input: string }[] = [];
  for (const step of run.steps) {
    if (step.toolCalls) {
      for (const tc of step.toolCalls) {
        toolSequence.push({ name: tc.name, input: JSON.stringify(tc.input).slice(0, 100) });
      }
    }
  }
  
  for (let i = 0; i < toolSequence.length - 2; i++) {
    if (
      toolSequence[i].name === toolSequence[i + 1].name &&
      toolSequence[i].name === toolSequence[i + 2].name &&
      toolSequence[i].input === toolSequence[i + 1].input &&
      toolSequence[i].input === toolSequence[i + 2].input
    ) {
      warnings.push({
        type: "loop",
        message: `repeated ${toolSequence[i].name} call 3+ times`,
        toolName: toolSequence[i].name,
      });
      break;
    }
  }
  
  // detect slow tool calls (>30s)
  for (let i = 0; i < run.steps.length; i++) {
    const step = run.steps[i];
    if (step.toolCalls) {
      for (const tc of step.toolCalls) {
        if (tc.duration && tc.duration > 30000) {
          warnings.push({
            type: "slow",
            message: `${tc.name} took ${(tc.duration / 1000).toFixed(1)}s`,
            stepIndex: i,
            toolName: tc.name,
          });
        }
      }
    }
  }
  
  // detect errors in tool results
  for (let i = 0; i < run.steps.length; i++) {
    const step = run.steps[i];
    if (step.toolCalls) {
      for (const tc of step.toolCalls) {
        if (tc.error || (typeof tc.result === "string" && tc.result.toLowerCase().includes("error"))) {
          warnings.push({
            type: "error",
            message: `${tc.name} returned error`,
            stepIndex: i,
            toolName: tc.name,
          });
        }
      }
    }
  }
  
  return warnings;
}

function parseAgentRun(messages: SessionMessage[], sessionId: string, projectId: string): AgentRun | null {
  if (messages.length === 0) return null;
  
  const run: AgentRun = {
    id: sessionId,
    sessionId,
    projectId,
    startTime: messages[0].timestamp || new Date().toISOString(),
    steps: [],
    totalTokens: { input: 0, output: 0, cached: 0 },
    cost: 0,
    toolCallCount: 0,
    warnings: [],
  };
  
  let stepIndex = 0;
  let lastTimestamp = run.startTime;
  let pendingToolCalls: Map<string, ToolCall> = new Map();
  
  for (const msg of messages) {
    if (msg.timestamp) {
      lastTimestamp = msg.timestamp;
    }
    
    if (msg.type === "user" && !run.prompt) {
      // get first user message as prompt
      const content = msg.message?.content;
      if (Array.isArray(content)) {
        const textBlock = content.find(c => c.type === "text");
        if (textBlock && textBlock.text) {
          run.prompt = textBlock.text.slice(0, 500);
        }
      }
    }
    
    if (msg.type === "assistant") {
      const content = msg.message?.content;
      const usage = msg.message?.usage;
      
      if (!run.model && msg.message?.model) {
        run.model = msg.message.model;
      }
      
      // track tokens
      if (usage) {
        run.totalTokens.input += usage.input_tokens || 0;
        run.totalTokens.output += usage.output_tokens || 0;
        run.totalTokens.cached += usage.cache_read_input_tokens || 0;
      }
      
      const step: Step = {
        index: stepIndex++,
        type: "llm",
        timestamp: msg.timestamp || lastTimestamp,
        model: msg.message?.model,
        tokens: {
          input: usage?.input_tokens || 0,
          output: usage?.output_tokens || 0,
        },
        toolCalls: [],
      };
      
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "text" && block.text) {
            step.textContent = (step.textContent || "") + block.text;
            run.response = block.text.slice(0, 500);
          }
          if (block.type === "tool_use" && block.name) {
            run.toolCallCount++;
            const toolCall: ToolCall = {
              name: block.name,
              id: block.id || `tc_${Date.now()}`,
              input: block.input || {},
              startTime: msg.timestamp,
            };
            step.toolCalls!.push(toolCall);
            pendingToolCalls.set(toolCall.id, toolCall);
          }
        }
      }
      
      run.steps.push(step);
    }
    
    // match tool results
    if (msg.type === "user") {
      const content = msg.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            const tc = pendingToolCalls.get(block.tool_use_id);
            if (tc) {
              tc.endTime = msg.timestamp;
              if (tc.startTime && tc.endTime) {
                tc.duration = new Date(tc.endTime).getTime() - new Date(tc.startTime).getTime();
              }
              const resultContent = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
              tc.result = resultContent?.slice(0, 200);
              if (typeof resultContent === "string" && resultContent.toLowerCase().includes("error")) {
                tc.error = "error in result";
              }
              pendingToolCalls.delete(block.tool_use_id);
            }
          }
        }
      }
    }
  }
  
  run.endTime = lastTimestamp;
  if (run.startTime && run.endTime) {
    run.duration = new Date(run.endTime).getTime() - new Date(run.startTime).getTime();
  }
  
  run.cost = calculateCost({
    input: run.totalTokens.input,
    output: run.totalTokens.output,
    cached: run.totalTokens.cached,
    cacheWrite: 0,
  });
  
  run.warnings = detectWarnings(run);
  
  return run;
}

async function collectAnalytics(): Promise<Analytics> {
  const analytics: Analytics = {
    totalProjects: 0,
    totalSessions: 0,
    regularSessions: 0,
    agentSessions: 0,
    totalUserMessages: 0,
    totalAssistantMessages: 0,
    totalToolUses: 0,
    modelUsage: {},
    dailyActivity: {},
    hourlyActivity: {},
    projectStats: {},
    toolUsage: {},
    tokenStats: {
      totalInput: 0,
      totalOutput: 0,
      totalCacheRead: 0,
      totalCacheCreation: 0,
    },
    sessionLengths: [],
    debugFileCount: 0,
    dateRange: { start: "", end: "" },
    totalCost: 0,
    agentRuns: [],
    warnings: [],
  };

  // get projects
  const projects = await getDirectories(PROJECTS_DIR);
  analytics.totalProjects = projects.length;

  let allDates: string[] = [];

  // process each project
  for (const project of projects) {
    const projectPath = join(PROJECTS_DIR, project);
    const sessionFiles = await getFiles(projectPath, ".jsonl");

    analytics.projectStats[project] = { sessions: sessionFiles.length, messages: 0 };

    for (const sessionFile of sessionFiles) {
      analytics.totalSessions++;
      
      const isAgent = sessionFile.startsWith("agent-");
      if (isAgent) {
        analytics.agentSessions++;
      } else {
        analytics.regularSessions++;
      }

      const filePath = join(projectPath, sessionFile);
      const messages = await parseJsonlFile(filePath);
      
      // parse as agent run for tracing
      const sessionId = sessionFile.replace(".jsonl", "");
      const agentRun = parseAgentRun(messages, sessionId, project);
      if (agentRun && agentRun.steps.length > 0) {
        analytics.agentRuns.push(agentRun);
        analytics.warnings.push(...agentRun.warnings);
      }
      
      let sessionMessageCount = 0;

      for (const msg of messages) {
        // timestamps
        if (msg.timestamp) {
          const date = msg.timestamp.split("T")[0];
          const hour = msg.timestamp.split("T")[1]?.split(":")[0];
          
          allDates.push(date);
          analytics.dailyActivity[date] = (analytics.dailyActivity[date] || 0) + 1;
          
          if (hour) {
            analytics.hourlyActivity[hour] = (analytics.hourlyActivity[hour] || 0) + 1;
          }
        }

        // message types
        if (msg.type === "user") {
          analytics.totalUserMessages++;
          sessionMessageCount++;
          analytics.projectStats[project].messages++;
        } else if (msg.type === "assistant") {
          analytics.totalAssistantMessages++;
          sessionMessageCount++;
          analytics.projectStats[project].messages++;

          // model usage
          const model = msg.message?.model;
          if (model) {
            analytics.modelUsage[model] = (analytics.modelUsage[model] || 0) + 1;
          }

          // token stats
          const usage = msg.message?.usage;
          if (usage) {
            analytics.tokenStats.totalInput += usage.input_tokens || 0;
            analytics.tokenStats.totalOutput += usage.output_tokens || 0;
            analytics.tokenStats.totalCacheRead += usage.cache_read_input_tokens || 0;
            analytics.tokenStats.totalCacheCreation += usage.cache_creation_input_tokens || 0;
          }

          // tool usage
          const content = msg.message?.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block.type === "tool_use") {
                analytics.totalToolUses++;
                const toolName = block.name || "unknown";
                analytics.toolUsage[toolName] = (analytics.toolUsage[toolName] || 0) + 1;
              }
            }
          }
        }
      }

      if (sessionMessageCount > 0) {
        analytics.sessionLengths.push(sessionMessageCount);
      }
    }
  }

  // calculate total cost
  analytics.totalCost = calculateCost({
    input: analytics.tokenStats.totalInput,
    output: analytics.tokenStats.totalOutput,
    cached: analytics.tokenStats.totalCacheRead,
    cacheWrite: analytics.tokenStats.totalCacheCreation,
  });

  // debug files
  try {
    const debugFiles = await getFiles(DEBUG_DIR, ".txt");
    analytics.debugFileCount = debugFiles.length;
  } catch {
    analytics.debugFileCount = 0;
  }

  // date range
  if (allDates.length > 0) {
    allDates.sort();
    analytics.dateRange.start = allDates[0];
    analytics.dateRange.end = allDates[allDates.length - 1];
  }
  
  // sort agent runs by start time descending
  analytics.agentRuns.sort((a, b) => 
    new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
  );

  return analytics;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

function generateHtml(analytics: Analytics): string {
  const sortedDays = Object.entries(analytics.dailyActivity)
    .sort(([a], [b]) => a.localeCompare(b));
  
  const sortedModels = Object.entries(analytics.modelUsage)
    .sort(([, a], [, b]) => b - a);

  const sortedTools = Object.entries(analytics.toolUsage)
    .sort(([, a], [, b]) => b - a);

  const sortedProjects = Object.entries(analytics.projectStats)
    .sort(([, a], [, b]) => b.messages - a.messages)
    .slice(0, 15);

  const sortedHours = Object.entries(analytics.hourlyActivity)
    .sort(([a], [b]) => a.localeCompare(b));

  const avgSessionLength = analytics.sessionLengths.length > 0
    ? (analytics.sessionLengths.reduce((a, b) => a + b, 0) / analytics.sessionLengths.length).toFixed(1)
    : 0;

  const maxSessionLength = analytics.sessionLengths.length > 0
    ? Math.max(...analytics.sessionLengths)
    : 0;

  const totalTokens = analytics.tokenStats.totalInput + analytics.tokenStats.totalOutput;
  const cacheHitRate = analytics.tokenStats.totalInput > 0 
    ? ((analytics.tokenStats.totalCacheRead / (analytics.tokenStats.totalInput + analytics.tokenStats.totalCacheRead)) * 100).toFixed(1)
    : 0;

  // find peak day
  const peakDay = sortedDays.reduce((max, curr) => curr[1] > max[1] ? curr : max, ["", 0]);
  
  // recent runs for the trace view
  const recentRuns = analytics.agentRuns.slice(0, 50);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>claude code analytics</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, monospace;
      background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
      color: #eee;
      min-height: 100vh;
      padding: 20px;
    }
    .container { max-width: 1600px; margin: 0 auto; }
    h1 {
      font-size: 2.5rem;
      margin-bottom: 10px;
      background: linear-gradient(90deg, #667eea, #764ba2);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .subtitle { color: #888; margin-bottom: 30px; font-size: 0.9rem; }
    .tabs {
      display: flex;
      gap: 10px;
      margin-bottom: 20px;
    }
    .tab {
      padding: 10px 20px;
      background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 8px;
      cursor: pointer;
      color: #888;
      transition: all 0.2s;
    }
    .tab:hover, .tab.active {
      background: rgba(102, 126, 234, 0.2);
      color: #fff;
      border-color: #667eea;
    }
    .tab-content { display: none; }
    .tab-content.active { display: block; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 20px;
      margin-bottom: 30px;
    }
    .card {
      background: rgba(255,255,255,0.05);
      border-radius: 16px;
      padding: 24px;
      backdrop-filter: blur(10px);
      border: 1px solid rgba(255,255,255,0.1);
    }
    .card h2 {
      font-size: 0.85rem;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: #888;
      margin-bottom: 15px;
    }
    .stat {
      font-size: 2.5rem;
      font-weight: bold;
      color: #667eea;
    }
    .stat-small { font-size: 1rem; color: #aaa; margin-top: 5px; }
    .stat-cost { color: #4ade80; }
    .chart-container { height: 300px; position: relative; }
    .wide { grid-column: span 2; }
    .list { list-style: none; }
    .list li {
      display: flex;
      justify-content: space-between;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255,255,255,0.05);
    }
    .list li:last-child { border-bottom: none; }
    .bar-bg {
      background: rgba(255,255,255,0.1);
      border-radius: 4px;
      height: 8px;
      flex: 1;
      margin: 0 15px;
    }
    .bar-fill {
      background: linear-gradient(90deg, #667eea, #764ba2);
      height: 100%;
      border-radius: 4px;
    }
    .tag {
      display: inline-block;
      padding: 4px 10px;
      background: rgba(102, 126, 234, 0.2);
      border-radius: 20px;
      font-size: 0.8rem;
      margin: 2px;
    }
    .warning-tag {
      background: rgba(251, 191, 36, 0.2);
      color: #fbbf24;
    }
    .error-tag {
      background: rgba(239, 68, 68, 0.2);
      color: #ef4444;
    }
    .footer { text-align: center; color: #666; margin-top: 40px; font-size: 0.8rem; }
    
    /* trace view styles */
    .runs-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .run-item {
      background: rgba(255,255,255,0.03);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 12px;
      padding: 16px;
      cursor: pointer;
      transition: all 0.2s;
    }
    .run-item:hover {
      background: rgba(255,255,255,0.06);
      border-color: rgba(102, 126, 234, 0.3);
    }
    .run-item.expanded {
      background: rgba(255,255,255,0.05);
      border-color: #667eea;
    }
    .run-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 15px;
    }
    .run-id {
      font-family: monospace;
      font-size: 0.75rem;
      color: #667eea;
    }
    .run-prompt {
      flex: 1;
      color: #ccc;
      font-size: 0.9rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .run-meta {
      display: flex;
      gap: 15px;
      font-size: 0.8rem;
      color: #888;
    }
    .run-meta span { display: flex; align-items: center; gap: 4px; }
    .run-warnings {
      margin-top: 8px;
    }
    .run-details {
      display: none;
      margin-top: 15px;
      padding-top: 15px;
      border-top: 1px solid rgba(255,255,255,0.1);
    }
    .run-item.expanded .run-details { display: block; }
    
    /* steps */
    .steps {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .step {
      display: flex;
      gap: 15px;
      padding: 12px;
      background: rgba(0,0,0,0.2);
      border-radius: 8px;
      border-left: 3px solid #667eea;
    }
    .step.tool { border-left-color: #764ba2; }
    .step-index {
      font-size: 0.7rem;
      color: #888;
      min-width: 50px;
    }
    .step-content { flex: 1; }
    .step-type {
      font-size: 0.7rem;
      text-transform: uppercase;
      color: #667eea;
      margin-bottom: 5px;
    }
    .step.tool .step-type { color: #764ba2; }
    .tool-call {
      background: rgba(118, 75, 162, 0.1);
      border-radius: 6px;
      padding: 10px;
      margin: 5px 0;
    }
    .tool-name {
      font-weight: bold;
      color: #a78bfa;
      font-size: 0.85rem;
    }
    .tool-duration {
      font-size: 0.75rem;
      color: #888;
      margin-left: 10px;
    }
    .tool-params {
      font-family: monospace;
      font-size: 0.75rem;
      color: #888;
      margin-top: 5px;
      max-height: 100px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .tool-result {
      font-family: monospace;
      font-size: 0.75rem;
      color: #4ade80;
      margin-top: 5px;
      max-height: 60px;
      overflow-y: auto;
    }
    .tool-result.error { color: #ef4444; }
    .text-content {
      font-size: 0.85rem;
      color: #ccc;
      max-height: 150px;
      overflow-y: auto;
      white-space: pre-wrap;
    }
    .step-meta {
      font-size: 0.7rem;
      color: #666;
      margin-top: 5px;
    }
    
    /* filters */
    .filters {
      display: flex;
      gap: 10px;
      margin-bottom: 15px;
      flex-wrap: wrap;
    }
    .filter-input {
      background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 6px;
      padding: 8px 12px;
      color: #eee;
      font-size: 0.85rem;
    }
    .filter-input:focus {
      outline: none;
      border-color: #667eea;
    }
    .filter-select {
      background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 6px;
      padding: 8px 12px;
      color: #eee;
      font-size: 0.85rem;
    }
    
    @media (max-width: 768px) {
      .wide { grid-column: span 1; }
      h1 { font-size: 1.8rem; }
      .run-header { flex-direction: column; align-items: flex-start; }
      .run-meta { flex-wrap: wrap; }
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>claude code analytics</h1>
    <p class="subtitle">local observability for your ai coding sessions • ${analytics.dateRange.start} to ${analytics.dateRange.end}</p>

    <div class="tabs">
      <div class="tab active" onclick="switchTab('overview')">overview</div>
      <div class="tab" onclick="switchTab('traces')">traces</div>
      <div class="tab" onclick="switchTab('warnings')">warnings (${analytics.warnings.length})</div>
    </div>

    <!-- overview tab -->
    <div id="overview" class="tab-content active">
      <div class="grid">
        <div class="card">
          <h2>projects</h2>
          <div class="stat">${analytics.totalProjects}</div>
          <div class="stat-small">unique working directories</div>
        </div>

        <div class="card">
          <h2>sessions</h2>
          <div class="stat">${analytics.totalSessions}</div>
          <div class="stat-small">${analytics.regularSessions} regular • ${analytics.agentSessions} agent spawns</div>
        </div>

        <div class="card">
          <h2>messages</h2>
          <div class="stat">${(analytics.totalUserMessages + analytics.totalAssistantMessages).toLocaleString()}</div>
          <div class="stat-small">${analytics.totalUserMessages.toLocaleString()} sent • ${analytics.totalAssistantMessages.toLocaleString()} received</div>
        </div>

        <div class="card">
          <h2>tool uses</h2>
          <div class="stat">${analytics.totalToolUses.toLocaleString()}</div>
          <div class="stat-small">file reads, edits, bash commands</div>
        </div>

        <div class="card">
          <h2>avg session length</h2>
          <div class="stat">${avgSessionLength}</div>
          <div class="stat-small">messages per session • max: ${maxSessionLength}</div>
        </div>

        <div class="card">
          <h2>cache hit rate</h2>
          <div class="stat">${cacheHitRate}%</div>
          <div class="stat-small">${(analytics.tokenStats.totalCacheRead / 1000000).toFixed(2)}M tokens cached</div>
        </div>

        <div class="card">
          <h2>estimated cost</h2>
          <div class="stat stat-cost">$${analytics.totalCost.toFixed(2)}</div>
          <div class="stat-small">based on claude 3.5 sonnet pricing</div>
        </div>

        <div class="card">
          <h2>total tokens</h2>
          <div class="stat">${(totalTokens / 1000000).toFixed(2)}M</div>
          <div class="stat-small">${(analytics.tokenStats.totalInput / 1000000).toFixed(2)}M in • ${(analytics.tokenStats.totalOutput / 1000000).toFixed(2)}M out</div>
        </div>
      </div>

      <div class="grid">
        <div class="card wide">
          <h2>daily activity</h2>
          <div class="chart-container">
            <canvas id="dailyChart"></canvas>
          </div>
        </div>

        <div class="card">
          <h2>models used</h2>
          <ul class="list">
            ${sortedModels.slice(0, 6).map(([model, count]) => {
              const maxCount = sortedModels[0][1];
              const pct = (count / maxCount * 100).toFixed(0);
              const shortName = model.replace('claude-', '').replace(/-\d+$/, '');
              return `<li>
                <span>${shortName}</span>
                <div class="bar-bg"><div class="bar-fill" style="width: ${pct}%"></div></div>
                <span>${count.toLocaleString()}</span>
              </li>`;
            }).join('')}
          </ul>
        </div>

        <div class="card">
          <h2>tools breakdown</h2>
          <ul class="list">
            ${sortedTools.slice(0, 8).map(([tool, count]) => {
              const maxCount = sortedTools[0][1];
              const pct = (count / maxCount * 100).toFixed(0);
              return `<li>
                <span>${tool}</span>
                <div class="bar-bg"><div class="bar-fill" style="width: ${pct}%"></div></div>
                <span>${count.toLocaleString()}</span>
              </li>`;
            }).join('')}
          </ul>
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <h2>hourly activity</h2>
          <div class="chart-container">
            <canvas id="hourlyChart"></canvas>
          </div>
        </div>

        <div class="card">
          <h2>top projects</h2>
          <ul class="list">
            ${sortedProjects.map(([project, stats]) => {
              const maxMsgs = sortedProjects[0][1].messages;
              const pct = (stats.messages / maxMsgs * 100).toFixed(0);
              const shortName = project.replace(/-Users-aleks-/g, '').replace(/-/g, '/').slice(0, 30);
              return `<li>
                <span title="${project}">${shortName}</span>
                <div class="bar-bg"><div class="bar-fill" style="width: ${pct}%"></div></div>
                <span>${stats.messages}</span>
              </li>`;
            }).join('')}
          </ul>
        </div>
      </div>

      <div class="card">
        <h2>session activity</h2>
        <p style="margin-bottom: 15px; color: #888;">distribution of messages per session</p>
        <div>
          ${(() => {
            const buckets: Record<string, number> = {
              '1-5': 0, '6-10': 0, '11-20': 0, '21-50': 0, '51-100': 0, '100+': 0
            };
            for (const len of analytics.sessionLengths) {
              if (len <= 5) buckets['1-5']++;
              else if (len <= 10) buckets['6-10']++;
              else if (len <= 20) buckets['11-20']++;
              else if (len <= 50) buckets['21-50']++;
              else if (len <= 100) buckets['51-100']++;
              else buckets['100+']++;
            }
            return Object.entries(buckets).map(([range, count]) => 
              `<span class="tag">${range}: ${count}</span>`
            ).join('');
          })()}
        </div>
      </div>
    </div>

    <!-- traces tab -->
    <div id="traces" class="tab-content">
      <div class="card">
        <h2>agent runs</h2>
        <div class="filters">
          <input type="text" class="filter-input" id="searchFilter" placeholder="search prompts..." oninput="filterRuns()">
          <select class="filter-select" id="projectFilter" onchange="filterRuns()">
            <option value="">all projects</option>
            ${[...new Set(recentRuns.map(r => r.projectId))].map(p => 
              `<option value="${p}">${p.replace(/-Users-aleks-/g, '').replace(/-/g, '/').slice(0, 40)}</option>`
            ).join('')}
          </select>
          <select class="filter-select" id="warningFilter" onchange="filterRuns()">
            <option value="">all runs</option>
            <option value="warnings">with warnings</option>
            <option value="clean">no warnings</option>
          </select>
        </div>
        <div class="runs-list" id="runsList">
          ${recentRuns.map((run, idx) => `
            <div class="run-item" data-idx="${idx}" data-project="${run.projectId}" data-has-warnings="${run.warnings.length > 0}" onclick="toggleRun(${idx})">
              <div class="run-header">
                <span class="run-id">${run.id.slice(0, 8)}...</span>
                <span class="run-prompt">${escapeHtml(run.prompt || 'no prompt')}</span>
                <div class="run-meta">
                  <span title="duration">${run.duration ? formatDuration(run.duration) : '-'}</span>
                  <span title="cost">$${run.cost.toFixed(4)}</span>
                  <span title="tool calls">${run.toolCallCount} tools</span>
                  <span title="steps">${run.steps.length} steps</span>
                </div>
              </div>
              ${run.warnings.length > 0 ? `
                <div class="run-warnings">
                  ${run.warnings.map(w => `<span class="tag ${w.type === 'error' ? 'error-tag' : 'warning-tag'}">${w.type}: ${w.message}</span>`).join('')}
                </div>
              ` : ''}
              <div class="run-details">
                <div class="steps">
                  ${run.steps.map((step, sIdx) => `
                    <div class="step ${step.toolCalls && step.toolCalls.length > 0 ? 'tool' : ''}">
                      <div class="step-index">Step ${sIdx + 1}</div>
                      <div class="step-content">
                        <div class="step-type">${step.type === 'llm' ? 'LLM Call' : 'Tool'}</div>
                        ${step.toolCalls && step.toolCalls.length > 0 ? step.toolCalls.map(tc => `
                          <div class="tool-call">
                            <span class="tool-name">${tc.name}</span>
                            <span class="tool-duration">${tc.duration ? formatDuration(tc.duration) : ''}</span>
                            <div class="tool-params">${escapeHtml(JSON.stringify(tc.input, null, 2).slice(0, 500))}</div>
                            ${tc.result ? `<div class="tool-result ${tc.error ? 'error' : ''}">${escapeHtml(String(tc.result))}</div>` : ''}
                          </div>
                        `).join('') : ''}
                        ${step.textContent ? `<div class="text-content">${escapeHtml(step.textContent.slice(0, 500))}</div>` : ''}
                        <div class="step-meta">
                          ${step.tokens ? `${step.tokens.input + step.tokens.output} tokens` : ''} 
                          ${step.model ? `• ${step.model.replace('claude-', '')}` : ''}
                        </div>
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    <!-- warnings tab -->
    <div id="warnings" class="tab-content">
      <div class="card">
        <h2>detected issues</h2>
        <p style="margin-bottom: 20px; color: #888;">potential problems found in your sessions</p>
        ${analytics.warnings.length === 0 ? `
          <p style="color: #4ade80;">no warnings detected - looking good!</p>
        ` : `
          <div class="runs-list">
            ${analytics.warnings.map(w => `
              <div class="run-item" style="cursor: default;">
                <div class="run-header">
                  <span class="tag ${w.type === 'error' ? 'error-tag' : 'warning-tag'}">${w.type}</span>
                  <span class="run-prompt">${w.message}</span>
                  ${w.toolName ? `<span class="run-meta"><span>${w.toolName}</span></span>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
      
      <div class="grid" style="margin-top: 20px;">
        <div class="card">
          <h2>warning breakdown</h2>
          <ul class="list">
            ${(() => {
              const counts: Record<string, number> = {};
              for (const w of analytics.warnings) {
                counts[w.type] = (counts[w.type] || 0) + 1;
              }
              return Object.entries(counts)
                .sort(([,a], [,b]) => b - a)
                .map(([type, count]) => `
                  <li>
                    <span class="tag ${type === 'error' ? 'error-tag' : 'warning-tag'}">${type}</span>
                    <span>${count}</span>
                  </li>
                `).join('') || '<li><span style="color: #4ade80;">all clear!</span></li>';
            })()}
          </ul>
        </div>
      </div>
    </div>

    <p class="footer">generated ${new Date().toISOString()} • meow</p>
  </div>

  <script>
    const dailyData = ${JSON.stringify(sortedDays)};
    const hourlyData = ${JSON.stringify(sortedHours)};

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    function formatDuration(ms) {
      if (ms < 1000) return ms + 'ms';
      if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
      return (ms / 60000).toFixed(1) + 'm';
    }

    function switchTab(tabId) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
      document.querySelector(\`.tab[onclick="switchTab('\${tabId}')"]\`).classList.add('active');
      document.getElementById(tabId).classList.add('active');
    }

    function toggleRun(idx) {
      const item = document.querySelector(\`.run-item[data-idx="\${idx}"]\`);
      item.classList.toggle('expanded');
    }

    function filterRuns() {
      const search = document.getElementById('searchFilter').value.toLowerCase();
      const project = document.getElementById('projectFilter').value;
      const warning = document.getElementById('warningFilter').value;
      
      document.querySelectorAll('.run-item').forEach(item => {
        const prompt = item.querySelector('.run-prompt').textContent.toLowerCase();
        const itemProject = item.dataset.project;
        const hasWarnings = item.dataset.hasWarnings === 'true';
        
        let show = true;
        if (search && !prompt.includes(search)) show = false;
        if (project && itemProject !== project) show = false;
        if (warning === 'warnings' && !hasWarnings) show = false;
        if (warning === 'clean' && hasWarnings) show = false;
        
        item.style.display = show ? 'block' : 'none';
      });
    }

    new Chart(document.getElementById('dailyChart'), {
      type: 'bar',
      data: {
        labels: dailyData.map(d => d[0].slice(5)),
        datasets: [{
          data: dailyData.map(d => d[1]),
          backgroundColor: 'rgba(102, 126, 234, 0.6)',
          borderColor: 'rgba(102, 126, 234, 1)',
          borderWidth: 1,
          borderRadius: 4,
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#888' } },
          x: { grid: { display: false }, ticks: { color: '#888', maxRotation: 45 } }
        }
      }
    });

    new Chart(document.getElementById('hourlyChart'), {
      type: 'bar',
      data: {
        labels: hourlyData.map(d => d[0] + ':00'),
        datasets: [{
          data: hourlyData.map(d => d[1]),
          backgroundColor: 'rgba(118, 75, 162, 0.6)',
          borderColor: 'rgba(118, 75, 162, 1)',
          borderWidth: 1,
          borderRadius: 4,
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#888' } },
          x: { grid: { display: false }, ticks: { color: '#888' } }
        }
      }
    });
  </script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function main() {
  console.log("collecting claude code analytics...\n");
  
  const analytics = await collectAnalytics();
  
  console.log(`projects: ${analytics.totalProjects}`);
  console.log(`sessions: ${analytics.totalSessions} (${analytics.regularSessions} regular, ${analytics.agentSessions} agents)`);
  console.log(`messages: ${analytics.totalUserMessages + analytics.totalAssistantMessages}`);
  console.log(`tool uses: ${analytics.totalToolUses}`);
  console.log(`tokens: ${((analytics.tokenStats.totalInput + analytics.tokenStats.totalOutput) / 1000000).toFixed(2)}M`);
  console.log(`estimated cost: $${analytics.totalCost.toFixed(2)}`);
  console.log(`warnings: ${analytics.warnings.length}\n`);

  const html = generateHtml(analytics);
  const outputPath = join(CLAUDE_DIR, "analytics-report.html");
  
  await writeFile(outputPath, html);
  console.log(`report generated: ${outputPath}`);
  console.log(`\nopen with: open "${outputPath}"`);
}

main().catch(console.error);
