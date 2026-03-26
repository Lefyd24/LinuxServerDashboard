import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const src = join(root, "node_modules", "@xterm", "xterm", "css", "xterm.css");
const destDir = join(root, "static", "css");
const dest = join(destDir, "xterm.css");

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);
console.log("Copied xterm.css to static/css/xterm.css");
