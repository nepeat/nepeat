import { statSync } from 'node:fs';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const LONG = 10_000;

/**
 * Starts the longest files first, so that none of them is still running when all others are done. The rest stays
 * together by project, because a process can only go on with a file of the same project.
 */
export default class LongestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    /** In milliseconds the last time, if there was one. A file that nobody has run here takes about as many as it has bytes. */
    const timeOf = (file: TestSpecification) =>
      this.ctx.cache.getTestSpecificationResult(file)?.duration ?? statSync(file.moduleId).size;
    const times = new Map(files.map((file) => [file, timeOf(file)]));
    const isLong = (file: TestSpecification) => times.get(file)! > LONG;
    return files.toSorted(
      (a, b) =>
        Number(isLong(b)) - Number(isLong(a)) ||
        (isLong(a) ? 0 : b.project.name.localeCompare(a.project.name)) ||
        times.get(b)! - times.get(a)!,
    );
  }
}
