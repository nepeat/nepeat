import { inject, TestRunner, vi, type RunnerTestCase, type RunnerTestFile, type RunnerTestSuite, type TestRunnerConfig } from 'vitest';

declare module 'vitest' {
  interface ProvidedContext {
    /** Which tests of each long file run here: every `of`-th one, beginning with number `number`. */
    slice: { number: number; of: number; long: string[] };
  }
}

/** Leaves only the tests of this slice in a long file. The other slices have the rest of them. */
function cut(file: RunnerTestFile) {
  const { number, of, long } = inject('slice');
  if (!long.some((path) => file.filepath.endsWith(path))) return;
  // Files that are cut unevenly must not all give the longest piece to the same slice.
  let next = [...file.name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  const keep = (suite: RunnerTestSuite) => {
    suite.tasks = suite.tasks.filter((task) => (task.type === 'suite' ? keep(task) : next++ % of === number));
    return suite.tasks.length > 0;
  };
  keep(file);
}

/** Runs one slice of each file, so that a long file can run in several processes or on several machines at once. */
export default class SliceRunner extends TestRunner {
  declare onCollected?: (files: RunnerTestFile[]) => unknown;
  private isReady = false;

  constructor(config: TestRunnerConfig) {
    super(config);
    // A file can have fewer tests than there are slices.
    config.passWithNoTests = true;
  }

  onBeforeCollect() {
    // The process is shared, but each file gets its own copy of our modules, and so of their variables and hooks.
    vi.resetModules();
    if (this.isReady) return;
    // Vitest has added its own `onCollected` by now, which reports the tests of a file.
    this.isReady = true;
    const report = this.onCollected;
    this.onCollected = (files) => {
      const empty = files.find((file) => file.tasks.length === 0 && file.result?.state !== 'fail');
      if (empty) throw new Error(`There are no tests in ${empty.name}`);
      files.forEach(cut);
      return report?.(files);
    };
  }

  /** Lets the process hear its connections between two tests. PostgreSQL waits for one that does not answer. */
  async onAfterRunTask(test: RunnerTestCase) {
    super.onAfterRunTask(test);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
