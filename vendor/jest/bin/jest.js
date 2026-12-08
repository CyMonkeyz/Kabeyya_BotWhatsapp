#!/usr/bin/env node

const { run } = require('../runner');

run({
  rootDir: process.cwd(),
  patterns: process.argv.slice(2),
}).then((code) => {
  process.exitCode = code;
}).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
