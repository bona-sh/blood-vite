#!/usr/bin/env node
// For specs that start the command line themselves: becomes the command that a user starts, with a log
// of who serves. The tests read its output and stop it, so there must be no process between.
import fs from "node:fs";
import { command, engineLog, environment, note } from "./native-command.mjs";

const log = engineLog();
note({ event: "cli", log, cwd: process.cwd() });
process.execve(process.execPath, [process.execPath, fs.realpathSync(command), ...process.argv.slice(2)], { ...environment(), BLOOD_VITE_ENGINE_LOG: log });
