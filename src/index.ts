import { collectClaudeAnalytics } from "./collectors/claude.js";
import { collectOpenCodeAnalytics } from "./collectors/opencode.js";
import type { Analytics } from "./types.js";
import {
  colors,
  CLAUDE_ASCII,
  WRAPPED_ASCII,
  OPENCODE_ASCII,
  sleep,
  hideCursor,
  showCursor,
  animateText,
  showLoadingBar,
  fadeInText,
  showSlide,
  countUp,
} from "./ui.js";

function getPersonality(analytics: Analytics): { title: string; description: string } {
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

async function runWrapped(source: "claude" | "opencode"): Promise<void> {
  hideCursor();

  const isOpenCode = source === "opencode";
  const titleAscii = isOpenCode ? OPENCODE_ASCII : CLAUDE_ASCII;
  const titleColor = isOpenCode ? colors.green : colors.cyan;
  const sourceName = isOpenCode ? "opencode" : "claude";

  try {
    // intro slide
    await showSlide(async () => {
      console.log("\n\n");
      await fadeInText(titleAscii.split("\n"), titleColor);
      await sleep(500);
      await fadeInText(WRAPPED_ASCII.split("\n"), colors.magenta);
      console.log("\n");
      await animateText(colors.dim("your 2025 year in ai-assisted coding"), 40);
      console.log("\n");
    }, 3000);

    // loading
    await showSlide(async () => {
      console.log("\n\n");
      await showLoadingBar("loading your year in review...", 2500);
    }, 500);

    const analytics = isOpenCode
      ? await collectOpenCodeAnalytics()
      : await collectClaudeAnalytics();

    // date range
    await showSlide(async () => {
      console.log("\n\n");
      console.log(colors.dim("━".repeat(50)));
      console.log();
      await animateText(
        `${titleColor(analytics.dateRange.start)} → ${colors.magenta(analytics.dateRange.end)}`,
        50
      );
      console.log("\n");
      console.log(colors.dim(`your ${sourceName} journey`));
      console.log(colors.dim("━".repeat(50)));
    }, 2500);

    // total conversations
    await showSlide(async () => {
      console.log("\n\n");
      console.log(colors.dim("you had"));
      console.log();
      await countUp(analytics.totalMessages, 1500);
      console.log();
      console.log(colors.magenta(`conversations with ${sourceName}`));
      console.log();
      console.log(
        colors.dim(`across ${analytics.totalSessions} sessions in ${analytics.totalProjects} projects`)
      );
    }, 3000);

    // tools used (only for claude)
    if (analytics.totalToolUses > 0) {
      await showSlide(async () => {
        console.log("\n\n");
        console.log(colors.dim(`${sourceName} used tools`));
        console.log();
        await countUp(analytics.totalToolUses, 1500, " times");
        console.log();
        console.log(colors.dim("\nyour top tools:"));
        const topTools = Object.entries(analytics.toolUsage)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 5);
        for (const [tool, count] of topTools) {
          await sleep(200);
          console.log(`  ${titleColor("▸")} ${tool}: ${colors.yellow(count.toLocaleString())}`);
        }
      }, 4000);
    }

    // tokens & cost
    await showSlide(async () => {
      const totalTokens = analytics.tokenStats.totalInput + analytics.tokenStats.totalOutput;
      console.log("\n\n");
      console.log(colors.dim("together you processed"));
      console.log();
      await countUp(Math.round(totalTokens / 1_000_000), 1500, "M tokens");
      console.log();
      console.log(colors.dim(`estimated cost: ${colors.green(`$${analytics.totalCost.toFixed(2)}`)}`));
      console.log();
      const cacheRate = analytics.tokenStats.totalInput + analytics.tokenStats.totalCacheRead > 0
        ? (
            (analytics.tokenStats.totalCacheRead /
              (analytics.tokenStats.totalInput + analytics.tokenStats.totalCacheRead)) *
            100
          ).toFixed(1)
        : "0";
      console.log(colors.dim(`cache hit rate: ${titleColor(`${cacheRate}%`)}`));
    }, 3500);

    // top projects
    await showSlide(async () => {
      console.log("\n\n");
      console.log(colors.dim("your top projects"));
      console.log();
      for (let i = 0; i < analytics.topProjects.length; i++) {
        const project = analytics.topProjects[i];
        if (!project) continue;
        await sleep(300);
        const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : "  ";
        console.log(
          `${medal} ${titleColor(project.name)} ${colors.dim("—")} ${colors.yellow(
            project.messages.toLocaleString()
          )} messages`
        );
      }
    }, 4000);

    // peak hours
    await showSlide(async () => {
      console.log("\n\n");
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

    // personality
    await showSlide(async () => {
      const personality = getPersonality(analytics);
      console.log("\n\n");
      console.log(colors.dim("you are..."));
      await sleep(1000);
      console.log();
      console.log(colors.bold(titleColor(personality.title.toUpperCase())));
      console.log();
      await animateText(colors.magenta(personality.description), 50);
      console.log();
    }, 4000);

    // fun stats
    await showSlide(async () => {
      console.log("\n\n");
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

    // outro
    await showSlide(async () => {
      console.log("\n\n");
      await fadeInText(titleAscii.split("\n"), titleColor);
      await fadeInText(WRAPPED_ASCII.split("\n"), colors.magenta);
      console.log();
      console.log(colors.dim(`thanks for coding with ${sourceName} in 2025`));
      console.log();
      console.log(colors.dim("here's to an even better 2026 🚀"));
      console.log();
    }, 5000);
  } finally {
    showCursor();
  }
}

// parse args
const args = process.argv.slice(2);
const isOpenCode = args.includes("--opencode") || args.includes("-o");

runWrapped(isOpenCode ? "opencode" : "claude").catch(console.error);
