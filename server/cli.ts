import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashPassword, passwordProblem } from "./auth.ts";
import { DB_PATH } from "./config.ts";
import { openStore } from "./db.ts";

/** Reads a password without echoing it, or from standard input when piped. */
async function askPassword(prompt: string): Promise<string> {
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

const [command, username] = process.argv.slice(2);
const store = openStore(DB_PATH);

if (command === "list") {
  for (const u of store.listUsers()) console.log(`${u.username}  (created ${u.createdAt.slice(0, 10)})`);
} else if ((command === "add" || command === "password") && username?.trim()) {
  const user = store.findUser(username);
  if (command === "add" && user) fail(`${username} already exists.`);
  if (command === "password" && !user) fail(`There is no user called ${username}.`);
  const password = await askPassword(`Password for ${username}: `);
  const problem = passwordProblem(password);
  if (problem) fail(problem);
  const hash = await hashPassword(password);
  if (user) store.setPassword(user.id, hash);
  else store.createUser(username.trim(), hash);
  console.log(user ? `Changed the password for ${username}, and signed them out everywhere.` : `Created ${username}.`);
} else {
  fail("Usage:\n  npm run user -- add <username>\n  npm run user -- password <username>\n  npm run user -- list");
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
