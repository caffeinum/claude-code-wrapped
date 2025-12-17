import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Analytics, ClaudeSessionMessage } from "../types.js";
import { PRICING } from "../types.js";

const CLAUDE_DIR = `${process.env.HOME}/.claude`;
const PROJECTS_DIR = join(CLAUDE_DIR, "projects");

async function getDirectories(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function getFiles(path: string, extension?: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && (!extension || e.name.endsWith(extension)))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

async function parseJsonlFile(filePath: string): Promise<ClaudeSessionMessage[]> {
  try {
    const content = await readFile(filePath, "utf-8");
    const lines = content.split("\n").filter((line) => line.trim());
    return lines
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean) as ClaudeSessionMessage[];
  } catch {
    return [];
  }
}

export async function collectClaudeAnalytics(): Promise<Analytics> {
  const analytics: Analytics = {
    totalProjects: 0,
    totalSessions: 0,
    totalMessages: 0,
    totalToolUses: 0,
    modelUsage: {},
    dailyActivity: {},
    hourlyActivity: {},
    toolUsage: {},
    tokenStats: { totalInput: 0, totalOutput: 0, totalCacheRead: 0 },
    dateRange: { start: "", end: "" },
    totalCost: 0,
    longestSession: 0,
    lateNightSessions: 0,
    weekendSessions: 0,
    topProjects: [],
    mostActiveDay: { date: "", count: 0 },
    mostActiveHour: { hour: "", count: 0 },
    averageSessionLength: 0,
    codingStreaks: 0,
    source: "claude",
  };

  const projects = await getDirectories(PROJECTS_DIR);
  analytics.totalProjects = projects.length;

  const allDates: string[] = [];
  const projectStats: Record<string, number> = {};
  const sessionLengths: number[] = [];

  for (const project of projects) {
    const projectPath = join(PROJECTS_DIR, project);
    const sessionFiles = await getFiles(projectPath, ".jsonl");
    projectStats[project] = 0;

    for (const sessionFile of sessionFiles) {
      analytics.totalSessions++;
      const filePath = join(projectPath, sessionFile);
      const messages = await parseJsonlFile(filePath);
      let sessionMessageCount = 0;

      for (const msg of messages) {
        if (msg.timestamp) {
          const date = msg.timestamp.split("T")[0];
          const hour = msg.timestamp.split("T")[1]?.split(":")[0];
          const dayOfWeek = new Date(msg.timestamp).getDay();

          if (date) {
            allDates.push(date);
            analytics.dailyActivity[date] = (analytics.dailyActivity[date] || 0) + 1;
          }

          if (hour) {
            analytics.hourlyActivity[hour] = (analytics.hourlyActivity[hour] || 0) + 1;
            const hourNum = Number.parseInt(hour, 10);
            if (hourNum >= 0 && hourNum < 6) analytics.lateNightSessions++;
          }

          if (dayOfWeek === 0 || dayOfWeek === 6) analytics.weekendSessions++;
        }

        if (msg.type === "user" || msg.type === "assistant") {
          analytics.totalMessages++;
          sessionMessageCount++;
          projectStats[project]++;
        }

        if (msg.type === "assistant") {
          const model = msg.message?.model;
          if (model) {
            analytics.modelUsage[model] = (analytics.modelUsage[model] || 0) + 1;
          }

          const usage = msg.message?.usage;
          if (usage) {
            analytics.tokenStats.totalInput += usage.input_tokens || 0;
            analytics.tokenStats.totalOutput += usage.output_tokens || 0;
            analytics.tokenStats.totalCacheRead += usage.cache_read_input_tokens || 0;
          }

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
        sessionLengths.push(sessionMessageCount);
        if (sessionMessageCount > analytics.longestSession) {
          analytics.longestSession = sessionMessageCount;
        }
      }
    }
  }

  // calculate cost
  analytics.totalCost =
    (analytics.tokenStats.totalInput / 1_000_000) * PRICING.input +
    (analytics.tokenStats.totalOutput / 1_000_000) * PRICING.output +
    (analytics.tokenStats.totalCacheRead / 1_000_000) * PRICING.cacheRead;

  // date range
  if (allDates.length > 0) {
    allDates.sort();
    analytics.dateRange.start = allDates[0] ?? "";
    analytics.dateRange.end = allDates[allDates.length - 1] ?? "";
  }

  // most active day
  for (const [date, count] of Object.entries(analytics.dailyActivity)) {
    if (count > analytics.mostActiveDay.count) {
      analytics.mostActiveDay = { date, count };
    }
  }

  // most active hour
  for (const [hour, count] of Object.entries(analytics.hourlyActivity)) {
    if (count > analytics.mostActiveHour.count) {
      analytics.mostActiveHour = { hour: `${hour}:00`, count };
    }
  }

  // top projects
  analytics.topProjects = Object.entries(projectStats)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([name, messages]) => ({
      name: name.replace(/-Users-[^-]+-/g, "").replace(/-/g, "/").slice(0, 40),
      messages,
    }));

  // average session length
  if (sessionLengths.length > 0) {
    analytics.averageSessionLength = Math.round(
      sessionLengths.reduce((a, b) => a + b, 0) / sessionLengths.length
    );
  }

  // coding streaks (consecutive days)
  const sortedDates = [...new Set(allDates)].sort();
  let currentStreak = 1;
  let maxStreak = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const prevDate = sortedDates[i - 1];
    const currDate = sortedDates[i];
    if (prevDate && currDate) {
      const prev = new Date(prevDate);
      const curr = new Date(currDate);
      const diffDays = (curr.getTime() - prev.getTime()) / (1000 * 60 * 60 * 24);
      if (diffDays === 1) {
        currentStreak++;
        maxStreak = Math.max(maxStreak, currentStreak);
      } else {
        currentStreak = 1;
      }
    }
  }
  analytics.codingStreaks = maxStreak;

  return analytics;
}
