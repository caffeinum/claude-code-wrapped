import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Analytics, OpenCodeSession, OpenCodeMessage } from "../types.js";
import { PRICING } from "../types.js";

const OPENCODE_SHARE = `${process.env.HOME}/.local/share/opencode`;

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

async function parseJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const content = await readFile(filePath, "utf-8");
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export async function collectOpenCodeAnalytics(): Promise<Analytics> {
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
    source: "opencode",
  };

  const allDates: string[] = [];
  const projectStats: Record<string, { name: string; messages: number }> = {};
  const sessionLengths: number[] = [];

  // get all project directories
  const sessionDir = join(OPENCODE_SHARE, "storage", "session");
  const projectDirs = await getDirectories(sessionDir);
  analytics.totalProjects = projectDirs.length;

  // process each project
  for (const projectId of projectDirs) {
    const projectPath = join(sessionDir, projectId);
    const sessionFiles = await getFiles(projectPath, ".json");

    for (const sessionFile of sessionFiles) {
      const sessionPath = join(projectPath, sessionFile);
      const session = await parseJsonFile<OpenCodeSession>(sessionPath);
      if (!session) continue;

      analytics.totalSessions++;

      // extract project name from directory
      const projectName = session.directory?.split("/").slice(-2).join("/") || projectId;
      if (!projectStats[projectId]) {
        projectStats[projectId] = { name: projectName, messages: 0 };
      }

      // get messages for this session
      const messageDir = join(OPENCODE_SHARE, "storage", "message", session.id);
      const messageFiles = await getFiles(messageDir, ".json");
      let sessionMessageCount = 0;

      for (const messageFile of messageFiles) {
        const messagePath = join(messageDir, messageFile);
        const message = await parseJsonFile<OpenCodeMessage>(messagePath);
        if (!message) continue;

        analytics.totalMessages++;
        sessionMessageCount++;
        projectStats[projectId].messages++;

        // timestamp from message
        const timestamp = new Date(message.time.created);
        const date = timestamp.toISOString().split("T")[0];
        const hour = timestamp.getHours().toString().padStart(2, "0");
        const dayOfWeek = timestamp.getDay();

        if (date) {
          allDates.push(date);
          analytics.dailyActivity[date] = (analytics.dailyActivity[date] || 0) + 1;
        }

        analytics.hourlyActivity[hour] = (analytics.hourlyActivity[hour] || 0) + 1;
        const hourNum = Number.parseInt(hour, 10);
        if (hourNum >= 0 && hourNum < 6) analytics.lateNightSessions++;
        if (dayOfWeek === 0 || dayOfWeek === 6) analytics.weekendSessions++;

        // model usage
        if (message.role === "assistant" && message.modelID) {
          analytics.modelUsage[message.modelID] = (analytics.modelUsage[message.modelID] || 0) + 1;

          // token stats
          if (message.tokens) {
            analytics.tokenStats.totalInput += message.tokens.input || 0;
            analytics.tokenStats.totalOutput += message.tokens.output || 0;
            analytics.tokenStats.totalCacheRead += message.tokens.cache?.read || 0;
          }

          // cost
          if (message.cost) {
            analytics.totalCost += message.cost;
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

  // if no cost from messages, calculate from tokens
  if (analytics.totalCost === 0) {
    analytics.totalCost =
      (analytics.tokenStats.totalInput / 1_000_000) * PRICING.input +
      (analytics.tokenStats.totalOutput / 1_000_000) * PRICING.output +
      (analytics.tokenStats.totalCacheRead / 1_000_000) * PRICING.cacheRead;
  }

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
  analytics.topProjects = Object.values(projectStats)
    .sort((a, b) => b.messages - a.messages)
    .slice(0, 5)
    .map(({ name, messages }) => ({
      name: name.slice(0, 40),
      messages,
    }));

  // average session length
  if (sessionLengths.length > 0) {
    analytics.averageSessionLength = Math.round(
      sessionLengths.reduce((a, b) => a + b, 0) / sessionLengths.length
    );
  }

  // coding streaks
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
