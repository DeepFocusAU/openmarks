import { execFileSync } from "node:child_process";
import { join } from "node:path";
export * from "../../server/auth.ts";

/** Scrambled the way the PHP server does it. */
export const hashPassword = async (password: string) =>
  execFileSync("php", ["-r", "require $argv[1]; echo OpenMarks\\hashPassword($argv[2]);", join(import.meta.dirname, "../start.php"), password]).toString();
