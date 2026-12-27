import { statSync } from 'node:fs';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const LONG = 5_000;

/**
 * Starts the longest files first, so that none of them is still running when all others are done. But the files of a
 * project whose files share their processes stay together, because a process ends when the next file is of another
 * project. Of those, the first slice comes last: it has all the short files.
 */
export default class LongestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    /** In milliseconds the last time, if there was one. A file that nobody has run here takes about as many as it has bytes. */
    const timeOf = (file: TestSpecification) =>
      this.ctx.cache.getTestSpecificationResult(file)?.duration ?? statSync(file.moduleId).size;
    const times = new Map(files.map((file) => [file, timeOf(file)]));
    const turn = (file: TestSpecification) => (!file.project.config.isolate ? 1 : times.get(file)! > LONG ? 0 : 2);
    return files.toSorted(
      (a, b) =>
        turn(a) - turn(b) ||
        (turn(a) === 1 ? b.project.name.localeCompare(a.project.name) : 0) ||
        times.get(b)! - times.get(a)!,
    );
  }
}
