/** Runs the tests in the extension host; VS Code calls it and fails the run when the promise rejects. */
export async function run(): Promise<void> {
  // The browser build runs in both hosts. Loaded here because loading it with this module makes VS Code call
  // mocha's own `run` instead of this one.
  // @ts-expect-error -- @types/mocha declares only the "mocha" entry.
  await import("mocha/mocha");
  mocha.setup({ ui: "bdd", reporter: "spec", timeout: 30_000 });
  await import("./extension-logger.test");
  await new Promise<void>((resolve, reject) => {
    // mocha.run() reads the page's URL, which the desktop host doesn't have; the prototype's doesn't.
    Mocha.prototype.run.call(mocha, (failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} test(s) failed`));
      } else {
        resolve();
      }
    });
  });
}
