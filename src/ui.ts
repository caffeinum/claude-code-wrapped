export const colors = {
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  magenta: (s: string) => `\x1b[35m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

export const CLAUDE_ASCII = `
 ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗
██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝
██║     ██║     ███████║██║   ██║██║  ██║█████╗  
██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝  
╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗
 ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝`;

export const WRAPPED_ASCII = `
██╗    ██╗██████╗  █████╗ ██████╗ ██████╗ ███████╗██████╗ 
██║    ██║██╔══██╗██╔══██╗██╔══██╗██╔══██╗██╔════╝██╔══██╗
██║ █╗ ██║██████╔╝███████║██████╔╝██████╔╝█████╗  ██║  ██║
██║███╗██║██╔══██╗██╔══██║██╔═══╝ ██╔═══╝ ██╔══╝  ██║  ██║
╚███╔███╔╝██║  ██║██║  ██║██║     ██║     ███████╗██████╔╝
 ╚══╝╚══╝ ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝     ╚═╝     ╚══════╝╚═════╝ `;

export const OPENCODE_ASCII = `
 ██████╗ ██████╗ ███████╗███╗   ██╗ ██████╗ ██████╗ ██████╗ ███████╗
██╔═══██╗██╔══██╗██╔════╝████╗  ██║██╔════╝██╔═══██╗██╔══██╗██╔════╝
██║   ██║██████╔╝█████╗  ██╔██╗ ██║██║     ██║   ██║██║  ██║█████╗  
██║   ██║██╔═══╝ ██╔══╝  ██║╚██╗██║██║     ██║   ██║██║  ██║██╔══╝  
╚██████╔╝██║     ███████╗██║ ╚████║╚██████╗╚██████╔╝██████╔╝███████╗
 ╚═════╝ ╚═╝     ╚══════╝╚═╝  ╚═══╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝`;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clearScreen(): void {
  process.stdout.write("\x1b[2J\x1b[H");
}

export function hideCursor(): void {
  process.stdout.write("\x1b[?25l");
}

export function showCursor(): void {
  process.stdout.write("\x1b[?25h");
}

export async function animateText(text: string, delay = 30): Promise<void> {
  for (const char of text) {
    process.stdout.write(char);
    await sleep(delay);
  }
}

export async function showLoadingBar(label: string, duration = 2000): Promise<void> {
  const width = 40;
  const steps = 50;
  const stepDuration = duration / steps;

  process.stdout.write(`\n${colors.dim(label)}\n`);

  for (let i = 0; i <= steps; i++) {
    const progress = i / steps;
    const filled = Math.floor(progress * width);
    const empty = width - filled;
    const bar = `${colors.cyan("█".repeat(filled))}${colors.dim("░".repeat(empty))}`;
    const percent = Math.floor(progress * 100);
    process.stdout.write(`\r${bar} ${percent}%`);
    await sleep(stepDuration);
  }
  process.stdout.write("\n");
}

export async function fadeInText(lines: string[], color: (s: string) => string): Promise<void> {
  for (const line of lines) {
    console.log(color(line));
    await sleep(50);
  }
}

export async function showSlide(content: () => Promise<void>, duration = 3000): Promise<void> {
  clearScreen();
  await content();
  await sleep(duration);
}

export async function countUp(target: number, duration = 1500, suffix = ""): Promise<void> {
  const steps = 30;
  const stepDuration = duration / steps;

  for (let i = 0; i <= steps; i++) {
    const current = Math.floor((i / steps) * target);
    process.stdout.write(`\r${colors.bold(colors.cyan(current.toLocaleString()))}${suffix}`);
    await sleep(stepDuration);
  }
  process.stdout.write(`\r${colors.bold(colors.cyan(target.toLocaleString()))}${suffix}\n`);
}
