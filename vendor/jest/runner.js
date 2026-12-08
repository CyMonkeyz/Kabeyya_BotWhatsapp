const fs = require('fs');
const path = require('path');
const assert = require('assert');

function collectTestFiles(rootDir, patterns) {
  const testsDir = path.join(rootDir, '__tests__');
  if (!fs.existsSync(testsDir)) return [];

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
        files.push(fullPath);
      }
    }
  };

  walk(testsDir);

  if (!patterns || patterns.length === 0) return files;

  return files.filter((file) => patterns.some((pattern) => file.includes(pattern)));
}

function createExpect(received) {
  return {
    toBe(expected) {
      if (received !== expected) {
        throw new assert.AssertionError({
          message: `Expected ${received} to be ${expected}`,
          actual: received,
          expected,
          operator: '===',
        });
      }
    },
    toEqual(expected) {
      assert.deepStrictEqual(received, expected);
    },
    toStrictEqual(expected) {
      assert.deepStrictEqual(received, expected);
    },
    toBeNaN() {
      if (!Number.isNaN(received)) {
        throw new assert.AssertionError({
          message: `Expected ${received} to be NaN`,
          actual: received,
          expected: NaN,
          operator: 'Number.isNaN',
        });
      }
    },
    toBeNull() {
      if (received !== null) {
        throw new assert.AssertionError({
          message: `Expected ${received} to be null`,
          actual: received,
          expected: null,
          operator: '===',
        });
      }
    },
    toBeGreaterThan(expected) {
      if (!(received > expected)) {
        throw new assert.AssertionError({
          message: `Expected ${received} to be greater than ${expected}`,
          actual: received,
          expected,
          operator: '>',
        });
      }
    },
  };
}

async function runTest(test) {
  try {
    const result = test.fn();
    if (result && typeof result.then === 'function') {
      await result;
    }
    return { ...test, status: 'passed' };
  } catch (error) {
    return { ...test, status: 'failed', error };
  }
}

async function run({ rootDir, patterns }) {
  const testFiles = collectTestFiles(rootDir, patterns);
  const tests = [];
  const suiteStack = [];

  global.describe = (name, fn) => {
    suiteStack.push(name);
    try { fn(); }
    finally { suiteStack.pop(); }
  };
  global.test = (name, fn) => {
    const fullName = [...suiteStack, name].join(' › ');
    tests.push({ name: fullName, fn });
  };
  global.it = global.test;
  global.expect = (value) => createExpect(value);

  for (const file of testFiles) {
    try {
      require(file);
    } catch (err) {
      tests.push({
        name: `${file} failed to load`,
        fn: () => { throw err; },
      });
    }
  }

  let passed = 0;
  let failed = 0;

  for (const test of tests) {
    const result = await runTest(test);
    if (result.status === 'passed') {
      passed += 1;
      console.log(`✓ ${result.name}`);
    } else {
      failed += 1;
      console.error(`✗ ${result.name}`);
      console.error(result.error && result.error.stack ? result.error.stack : result.error);
    }
  }

  console.log('\nTest Summary:');
  console.log(`  Passed: ${passed}`);
  console.log(`  Failed: ${failed}`);
  console.log(`  Total: ${passed + failed}`);

  delete global.describe;
  delete global.test;
  delete global.it;
  delete global.expect;

  return failed === 0 ? 0 : 1;
}

module.exports = { run };
