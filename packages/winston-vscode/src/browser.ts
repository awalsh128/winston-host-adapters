/**
 * VS Code adapter for web extensions (vscode.dev, github.dev). It is the package's `browser` entry,
 * so bundlers for the web use it instead of `index.ts`.
 *
 * It logs to a `LogOutputChannel` without Winston or the shared base, which both need Node modules.
 * It has the Node entry's exports except those that build on Winston transports, so log callsites
 * don't change between the two. `test/entry-parity.test.ts` holds the two entries together.
 */
export * from "./browser-benchmark";
export * from "./browser-logger";
export * from "./level";
export * from "./location";
