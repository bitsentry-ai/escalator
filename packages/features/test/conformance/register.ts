import test, { type TestOptions } from "node:test";
/** Registers a suite's scenarios; `skip` marks them skipped when no database is configured. */
export const conformanceTest =
  (options: TestOptions) =>
  (title: string, run: () => Promise<void>): void => {
    void test(title, options, run);
  };
