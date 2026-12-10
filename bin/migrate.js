#!/usr/bin/env node
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { buildProgram } from '../src/cli.js';
import { defaultSleep } from '../src/util.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(rootDir, '.env'), quiet: true });

function prompt(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (a) => {
      answered = true;
      rl.close();
      resolve(a);
    });
    rl.on('close', () => {
      if (!answered) resolve('');
    });
  });
}

const deps = {
  rootDir,
  env: process.env,
  log: (m) => console.log(m),
  error: (m) => console.error(m),
  fetch: globalThis.fetch,
  sleep: defaultSleep,
  prompt,
  now: () => new Date(),
  exitCode: 0,
};

try {
  await buildProgram(deps).parseAsync(process.argv);
} catch (e) {
  // commander usage errors (unknown option, missing argument)
  if (e && typeof e.exitCode === 'number') deps.exitCode = e.exitCode || deps.exitCode;
  else {
    console.error(e && e.message ? e.message : e);
    deps.exitCode = 1;
  }
}
process.exitCode = deps.exitCode;
