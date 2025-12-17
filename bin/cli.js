#!/usr/bin/env node
// src/collectors/claude.ts
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// src/types.ts
var PRICING = {
  input: 3,
  output: 15,
  cacheRead: 0.3,
  cacheWrite: 3.75
};

// src/collectors/claude.ts
var CLAUDE_DIR = `${process.env.HOME}/.claude`;
var PROJECTS_DIR = join(CLAUDE_DIR, "projects");
async function getDirectories(path) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}
async function getFiles(path, extension) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && (!extension || e.name.endsWith(extension))).map((e) => e.name);
  } catch {
    return [];
  }
}
async function parseJsonlFile(filePath) {
  try {
    const content = await readFile(filePath, "utf-8");
    const lines = content.split(`
`).filter((line) => line.trim());
    return lines.map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}
async function collectClaudeAnalytics() {
  const analytics = {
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
    source: "claude"
  };
  const projects = await getDirectories(PROJECTS_DIR);
  analytics.totalProjects = projects.length;
  const allDates = [];
  const projectStats = {};
  const sessionLengths = [];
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
            if (hourNum >= 0 && hourNum < 6)
              analytics.lateNightSessions++;
          }
          if (dayOfWeek === 0 || dayOfWeek === 6)
            analytics.weekendSessions++;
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
  analytics.totalCost = analytics.tokenStats.totalInput / 1e6 * PRICING.input + analytics.tokenStats.totalOutput / 1e6 * PRICING.output + analytics.tokenStats.totalCacheRead / 1e6 * PRICING.cacheRead;
  if (allDates.length > 0) {
    allDates.sort();
    analytics.dateRange.start = allDates[0] ?? "";
    analytics.dateRange.end = allDates[allDates.length - 1] ?? "";
  }
  for (const [date, count] of Object.entries(analytics.dailyActivity)) {
    if (count > analytics.mostActiveDay.count) {
      analytics.mostActiveDay = { date, count };
    }
  }
  for (const [hour, count] of Object.entries(analytics.hourlyActivity)) {
    if (count > analytics.mostActiveHour.count) {
      analytics.mostActiveHour = { hour: `${hour}:00`, count };
    }
  }
  analytics.topProjects = Object.entries(projectStats).sort(([, a], [, b]) => b - a).slice(0, 5).map(([name, messages]) => ({
    name: name.replace(/-Users-[^-]+-/g, "").replace(/-/g, "/").slice(0, 40),
    messages
  }));
  if (sessionLengths.length > 0) {
    analytics.averageSessionLength = Math.round(sessionLengths.reduce((a, b) => a + b, 0) / sessionLengths.length);
  }
  const sortedDates = [...new Set(allDates)].sort();
  let currentStreak = 1;
  let maxStreak = 1;
  for (let i = 1;i < sortedDates.length; i++) {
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

// src/collectors/opencode.ts
import { readdir as readdir2, readFile as readFile2 } from "node:fs/promises";
import { join as join2 } from "node:path";
var OPENCODE_SHARE = `${process.env.HOME}/.local/share/opencode`;
async function getDirectories2(path) {
  try {
    const entries = await readdir2(path, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}
async function getFiles2(path, extension) {
  try {
    const entries = await readdir2(path, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && (!extension || e.name.endsWith(extension))).map((e) => e.name);
  } catch {
    return [];
  }
}
async function parseJsonFile(filePath) {
  try {
    const content = await readFile2(filePath, "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}
async function collectOpenCodeAnalytics() {
  const analytics = {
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
    source: "opencode"
  };
  const allDates = [];
  const projectStats = {};
  const sessionLengths = [];
  const sessionDir = join2(OPENCODE_SHARE, "storage", "session");
  const projectDirs = await getDirectories2(sessionDir);
  analytics.totalProjects = projectDirs.length;
  for (const projectId of projectDirs) {
    const projectPath = join2(sessionDir, projectId);
    const sessionFiles = await getFiles2(projectPath, ".json");
    for (const sessionFile of sessionFiles) {
      const sessionPath = join2(projectPath, sessionFile);
      const session = await parseJsonFile(sessionPath);
      if (!session)
        continue;
      analytics.totalSessions++;
      const projectName = session.directory?.split("/").slice(-2).join("/") || projectId;
      if (!projectStats[projectId]) {
        projectStats[projectId] = { name: projectName, messages: 0 };
      }
      const messageDir = join2(OPENCODE_SHARE, "storage", "message", session.id);
      const messageFiles = await getFiles2(messageDir, ".json");
      let sessionMessageCount = 0;
      for (const messageFile of messageFiles) {
        const messagePath = join2(messageDir, messageFile);
        const message = await parseJsonFile(messagePath);
        if (!message)
          continue;
        analytics.totalMessages++;
        sessionMessageCount++;
        projectStats[projectId].messages++;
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
        if (hourNum >= 0 && hourNum < 6)
          analytics.lateNightSessions++;
        if (dayOfWeek === 0 || dayOfWeek === 6)
          analytics.weekendSessions++;
        if (message.role === "assistant" && message.modelID) {
          analytics.modelUsage[message.modelID] = (analytics.modelUsage[message.modelID] || 0) + 1;
          if (message.tokens) {
            analytics.tokenStats.totalInput += message.tokens.input || 0;
            analytics.tokenStats.totalOutput += message.tokens.output || 0;
            analytics.tokenStats.totalCacheRead += message.tokens.cache?.read || 0;
          }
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
  if (analytics.totalCost === 0) {
    analytics.totalCost = analytics.tokenStats.totalInput / 1e6 * PRICING.input + analytics.tokenStats.totalOutput / 1e6 * PRICING.output + analytics.tokenStats.totalCacheRead / 1e6 * PRICING.cacheRead;
  }
  if (allDates.length > 0) {
    allDates.sort();
    analytics.dateRange.start = allDates[0] ?? "";
    analytics.dateRange.end = allDates[allDates.length - 1] ?? "";
  }
  for (const [date, count] of Object.entries(analytics.dailyActivity)) {
    if (count > analytics.mostActiveDay.count) {
      analytics.mostActiveDay = { date, count };
    }
  }
  for (const [hour, count] of Object.entries(analytics.hourlyActivity)) {
    if (count > analytics.mostActiveHour.count) {
      analytics.mostActiveHour = { hour: `${hour}:00`, count };
    }
  }
  analytics.topProjects = Object.values(projectStats).sort((a, b) => b.messages - a.messages).slice(0, 5).map(({ name, messages }) => ({
    name: name.slice(0, 40),
    messages
  }));
  if (sessionLengths.length > 0) {
    analytics.averageSessionLength = Math.round(sessionLengths.reduce((a, b) => a + b, 0) / sessionLengths.length);
  }
  const sortedDates = [...new Set(allDates)].sort();
  let currentStreak = 1;
  let maxStreak = 1;
  for (let i = 1;i < sortedDates.length; i++) {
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

// src/ui.ts
var colors = {
  cyan: (s) => `\x1B[36m${s}\x1B[0m`,
  magenta: (s) => `\x1B[35m${s}\x1B[0m`,
  yellow: (s) => `\x1B[33m${s}\x1B[0m`,
  green: (s) => `\x1B[32m${s}\x1B[0m`,
  dim: (s) => `\x1B[2m${s}\x1B[0m`,
  bold: (s) => `\x1B[1m${s}\x1B[0m`
};
var CLAUDE_ASCII = `
 ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗
██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝
██║     ██║     ███████║██║   ██║██║  ██║█████╗  
██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝  
╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗
 ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝`;
var WRAPPED_ASCII = `
██╗    ██╗██████╗  █████╗ ██████╗ ██████╗ ███████╗██████╗ 
██║    ██║██╔══██╗██╔══██╗██╔══██╗██╔══██╗██╔════╝██╔══██╗
██║ █╗ ██║██████╔╝███████║██████╔╝██████╔╝█████╗  ██║  ██║
██║███╗██║██╔══██╗██╔══██║██╔═══╝ ██╔═══╝ ██╔══╝  ██║  ██║
╚███╔███╔╝██║  ██║██║  ██║██║     ██║     ███████╗██████╔╝
 ╚══╝╚══╝ ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝     ╚═╝     ╚══════╝╚═════╝ `;
var OPENCODE_ASCII = `
 ██████╗ ██████╗ ███████╗███╗   ██╗ ██████╗ ██████╗ ██████╗ ███████╗
██╔═══██╗██╔══██╗██╔════╝████╗  ██║██╔════╝██╔═══██╗██╔══██╗██╔════╝
██║   ██║██████╔╝█████╗  ██╔██╗ ██║██║     ██║   ██║██║  ██║█████╗  
██║   ██║██╔═══╝ ██╔══╝  ██║╚██╗██║██║     ██║   ██║██║  ██║██╔══╝  
╚██████╔╝██║     ███████╗██║ ╚████║╚██████╗╚██████╔╝██████╔╝███████╗
 ╚═════╝ ╚═╝     ╚══════╝╚═╝  ╚═══╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝`;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function clearScreen() {
  process.stdout.write("\x1B[2J\x1B[H");
}
function hideCursor() {
  process.stdout.write("\x1B[?25l");
}
function showCursor() {
  process.stdout.write("\x1B[?25h");
}
async function animateText(text, delay = 30) {
  for (const char of text) {
    process.stdout.write(char);
    await sleep(delay);
  }
}
async function showLoadingBar(label, duration = 2000) {
  const width = 40;
  const steps = 50;
  const stepDuration = duration / steps;
  process.stdout.write(`
${colors.dim(label)}
`);
  for (let i = 0;i <= steps; i++) {
    const progress = i / steps;
    const filled = Math.floor(progress * width);
    const empty = width - filled;
    const bar = `${colors.cyan("█".repeat(filled))}${colors.dim("░".repeat(empty))}`;
    const percent = Math.floor(progress * 100);
    process.stdout.write(`\r${bar} ${percent}%`);
    await sleep(stepDuration);
  }
  process.stdout.write(`
`);
}
async function fadeInText(lines, color) {
  for (const line of lines) {
    console.log(color(line));
    await sleep(50);
  }
}
async function showSlide(content, duration = 3000) {
  clearScreen();
  await content();
  await sleep(duration);
}
async function countUp(target, duration = 1500, suffix = "") {
  const steps = 30;
  const stepDuration = duration / steps;
  for (let i = 0;i <= steps; i++) {
    const current = Math.floor(i / steps * target);
    process.stdout.write(`\r${colors.bold(colors.cyan(current.toLocaleString()))}${suffix}`);
    await sleep(stepDuration);
  }
  process.stdout.write(`\r${colors.bold(colors.cyan(target.toLocaleString()))}${suffix}
`);
}

// src/index.ts
function getPersonality(analytics) {
  const lateNightRatio = analytics.lateNightSessions / analytics.totalMessages;
  const weekendRatio = analytics.weekendSessions / analytics.totalMessages;
  const toolsPerMessage = analytics.totalToolUses / analytics.totalMessages;
  if (lateNightRatio > 0.3) {
    return { title: "the night owl", description: "you code when the world sleeps" };
  }
  if (weekendRatio > 0.4) {
    return { title: "the weekend warrior", description: "saturdays are for shipping" };
  }
  if (toolsPerMessage > 2) {
    return { title: "the power user", description: "you squeeze every drop from ai" };
  }
  if (analytics.codingStreaks > 14) {
    return { title: "the streak master", description: "consistency is your superpower" };
  }
  if (analytics.averageSessionLength > 50) {
    return { title: "the deep diver", description: "you don't do shallow work" };
  }
  return { title: "the steady coder", description: "balanced and productive" };
}
async function runWrapped(source) {
  hideCursor();
  const isOpenCode = source === "opencode";
  const titleAscii = isOpenCode ? OPENCODE_ASCII : CLAUDE_ASCII;
  const titleColor = isOpenCode ? colors.green : colors.cyan;
  const sourceName = isOpenCode ? "opencode" : "claude";
  try {
    await showSlide(async () => {
      console.log(`

`);
      await fadeInText(titleAscii.split(`
`), titleColor);
      await sleep(500);
      await fadeInText(WRAPPED_ASCII.split(`
`), colors.magenta);
      console.log(`
`);
      await animateText(colors.dim("your 2025 year in ai-assisted coding"), 40);
      console.log(`
`);
    }, 3000);
    await showSlide(async () => {
      console.log(`

`);
      await showLoadingBar("loading your year in review...", 2500);
    }, 500);
    const analytics = isOpenCode ? await collectOpenCodeAnalytics() : await collectClaudeAnalytics();
    await showSlide(async () => {
      console.log(`

`);
      console.log(colors.dim("━".repeat(50)));
      console.log();
      await animateText(`${titleColor(analytics.dateRange.start)} → ${colors.magenta(analytics.dateRange.end)}`, 50);
      console.log(`
`);
      console.log(colors.dim(`your ${sourceName} journey`));
      console.log(colors.dim("━".repeat(50)));
    }, 2500);
    await showSlide(async () => {
      console.log(`

`);
      console.log(colors.dim("you had"));
      console.log();
      await countUp(analytics.totalMessages, 1500);
      console.log();
      console.log(colors.magenta(`conversations with ${sourceName}`));
      console.log();
      console.log(colors.dim(`across ${analytics.totalSessions} sessions in ${analytics.totalProjects} projects`));
    }, 3000);
    if (analytics.totalToolUses > 0) {
      await showSlide(async () => {
        console.log(`

`);
        console.log(colors.dim(`${sourceName} used tools`));
        console.log();
        await countUp(analytics.totalToolUses, 1500, " times");
        console.log();
        console.log(colors.dim(`
your top tools:`));
        const topTools = Object.entries(analytics.toolUsage).sort(([, a], [, b]) => b - a).slice(0, 5);
        for (const [tool, count] of topTools) {
          await sleep(200);
          console.log(`  ${titleColor("▸")} ${tool}: ${colors.yellow(count.toLocaleString())}`);
        }
      }, 4000);
    }
    await showSlide(async () => {
      const totalTokens = analytics.tokenStats.totalInput + analytics.tokenStats.totalOutput;
      console.log(`

`);
      console.log(colors.dim("together you processed"));
      console.log();
      await countUp(Math.round(totalTokens / 1e6), 1500, "M tokens");
      console.log();
      console.log(colors.dim(`estimated cost: ${colors.green(`$${analytics.totalCost.toFixed(2)}`)}`));
      console.log();
      const cacheRate = analytics.tokenStats.totalInput + analytics.tokenStats.totalCacheRead > 0 ? (analytics.tokenStats.totalCacheRead / (analytics.tokenStats.totalInput + analytics.tokenStats.totalCacheRead) * 100).toFixed(1) : "0";
      console.log(colors.dim(`cache hit rate: ${titleColor(`${cacheRate}%`)}`));
    }, 3500);
    await showSlide(async () => {
      console.log(`

`);
      console.log(colors.dim("your top projects"));
      console.log();
      for (let i = 0;i < analytics.topProjects.length; i++) {
        const project = analytics.topProjects[i];
        if (!project)
          continue;
        await sleep(300);
        const medal = i === 0 ? "\uD83E\uDD47" : i === 1 ? "\uD83E\uDD48" : i === 2 ? "\uD83E\uDD49" : "  ";
        console.log(`${medal} ${titleColor(project.name)} ${colors.dim("—")} ${colors.yellow(project.messages.toLocaleString())} messages`);
      }
    }, 4000);
    await showSlide(async () => {
      console.log(`

`);
      console.log(colors.dim("your peak coding time"));
      console.log();
      console.log(colors.bold(titleColor(analytics.mostActiveHour.hour)));
      console.log();
      console.log(colors.dim(`with ${analytics.mostActiveHour.count} messages`));
      console.log();
      if (analytics.lateNightSessions > 100) {
        console.log(colors.magenta(`${analytics.lateNightSessions} late night sessions (midnight-6am)`));
      }
    }, 3000);
    await showSlide(async () => {
      const personality = getPersonality(analytics);
      console.log(`

`);
      console.log(colors.dim("you are..."));
      await sleep(1000);
      console.log();
      console.log(colors.bold(titleColor(personality.title.toUpperCase())));
      console.log();
      await animateText(colors.magenta(personality.description), 50);
      console.log();
    }, 4000);
    await showSlide(async () => {
      console.log(`

`);
      console.log(colors.dim("fun facts"));
      console.log();
      await sleep(300);
      console.log(`  ${titleColor("▸")} longest session: ${colors.yellow(analytics.longestSession.toString())} messages`);
      await sleep(300);
      console.log(`  ${titleColor("▸")} longest streak: ${colors.yellow(analytics.codingStreaks.toString())} days`);
      await sleep(300);
      console.log(`  ${titleColor("▸")} weekend sessions: ${colors.yellow(analytics.weekendSessions.toLocaleString())}`);
      await sleep(300);
      console.log(`  ${titleColor("▸")} avg session length: ${colors.yellow(analytics.averageSessionLength.toString())} messages`);
    }, 4000);
    await showSlide(async () => {
      console.log(`

`);
      await fadeInText(titleAscii.split(`
`), titleColor);
      await fadeInText(WRAPPED_ASCII.split(`
`), colors.magenta);
      console.log();
      console.log(colors.dim(`thanks for coding with ${sourceName} in 2025`));
      console.log();
      console.log(colors.dim("here's to an even better 2026 \uD83D\uDE80"));
      console.log();
    }, 5000);
  } finally {
    showCursor();
  }
}
var args = process.argv.slice(2);
var isOpenCode = args.includes("--opencode") || args.includes("-o");
runWrapped(isOpenCode ? "opencode" : "claude").catch(console.error);
