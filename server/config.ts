import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
export const DATA_DIR = resolve(process.env.DATA_DIR ?? join(root, "data"));
export const DB_PATH = join(DATA_DIR, "openmarks.db");
export const DEPTH_DIR = join(DATA_DIR, "depth");
export const WORK_DIR = join(DATA_DIR, "work");
export const BACKUP_DIR = join(DATA_DIR, "backups");
export const WEB_DIR = join(root, "dist");
export const PORT = Number(process.env.PORT ?? 8080);
export const HOST = process.env.HOST ?? "127.0.0.1";
/** The address people open. Google sign-in only works at this one. */
export const PUBLIC_URL = (process.env.PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/+$/, "");
/** The JSON file downloaded from Google when creating a web client. */
export const GOOGLE_FILE = join(DATA_DIR, "google.json");
/** Set INSECURE_COOKIES=1 only to try the app over plain HTTP on your own machine. */
export const SECURE_COOKIES = process.env.INSECURE_COOKIES !== "1";
/** Set TRUST_PROXY=1 when a reverse proxy sits in front, so sign-in limits see each visitor's own address. */
export const TRUST_PROXY = process.env.TRUST_PROXY === "1";
