import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** Reads a password without echoing it, or from standard input when piped. */
export async function askPassword(prompt: string): Promise<string> {
  let muted = false;
  const output = new Writable({ write: (chunk, _enc, cb) => { if (!muted) process.stdout.write(chunk); cb(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  const answer = new Promise<string>((ok) => rl.question(process.stdin.isTTY ? prompt : "", ok));
  muted = true;
  const value = await answer;
  rl.close();
  if (process.stdin.isTTY) process.stdout.write("\n");
  return value;
}

export async function ask(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((ok) => rl.question(prompt, ok));
  rl.close();
  return answer;
}
