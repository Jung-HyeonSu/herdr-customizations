#!/usr/bin/env node
// Copies this herdr customization set into the Herdr app's folder.
//   node install.mjs            install (existing files are backed up first)
//
// Nothing is deleted. Files it replaces go to ~/.config/herdr-app/backups/<timestamp>/.
// Personal, machine-specific files (agent-usage local.json, run-configs.json) are
// created only when they are missing, so a second run never overwrites them.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const home = homedir();
const app = process.env.HERDR_APP_HOME || join(home, ".config", "herdr-app");
const usageConfigDir = join(home, ".config", "agent-usage");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupRoot = join(app, "backups", stamp);

const fill = (text) => text.replaceAll("__HOME__", home);
const log = (msg) => console.log(msg);

function backupAndCopyDir(from, to) {
  if (!existsSync(from)) return;
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dest = join(to, name);
    if (existsSync(dest)) {
      // Move the old copy out of the live folder so Herdr does not load it as a second mod.
      const bak = join(backupRoot, to.slice(app.length + 1), name);
      mkdirSync(dirname(bak), { recursive: true });
      renameSync(dest, bak);
    }
    cpSync(src, dest, { recursive: true });
    log(`  ${name}`);
  }
}

function backupAndCopyFile(from, to) {
  if (existsSync(to)) {
    const bak = join(backupRoot, to.slice(app.length + 1));
    mkdirSync(dirname(bak), { recursive: true });
    copyFileSync(to, bak);
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  log(`  ${to.slice(app.length + 1)}`);
}

function writeIfMissing(to, text) {
  const label = to.startsWith(app + "/") ? to.slice(app.length + 1) : to;
  if (existsSync(to)) { log(`  kept existing ${label}`); return; }
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, text);
  log(`  created ${label}`);
}

mkdirSync(app, { recursive: true });

log("Layouts:");
backupAndCopyDir(join(here, "layouts"), join(app, "layouts"));

log("Mods:");
backupAndCopyDir(join(here, "mods"), join(app, "mods"));

log("Themes:");
backupAndCopyDir(join(here, "themes"), join(app, "themes"));

log("Config:");
backupAndCopyFile(join(here, "config", "keys.json"), join(app, "keys.json"));
backupAndCopyFile(join(here, "config", "settings.json"), join(app, "settings.json"));

writeIfMissing(join(usageConfigDir, "config.toml"), readFileSync(join(here, "config", "agent-usage.config.toml"), "utf8"));
writeIfMissing(join(app, "mods", "agent-usage", "local.json"), fill(readFileSync(join(here, "config", "agent-usage.local.example.json"), "utf8")));
writeIfMissing(join(app, "run-configs.json"), fill(readFileSync(join(here, "config", "run-configs.example.json"), "utf8")));

log("");
log("Done. Herdr reloads mods in place. Backups (if any): " + backupRoot);
log("Needs separately (see README): the usagebar CLI for the Agent Usage panel, and the upstream plugins in THIRD_PARTY.md.");
