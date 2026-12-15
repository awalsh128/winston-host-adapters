/**
 * VS Code adapter for web extensions (vscode.dev, github.dev). Set as the package's `browser`
 * entry, so bundlers for the web use this instead of `index.ts`.
 *
 * It logs to a `LogOutputChannel` without Winston or the shared base, which both need Node
 * modules. The names match the Node entry where the feature exists, so an extension can switch
 * between them. Not included: custom transports, `child()`, Winston formats and file logging.
 */
export { ExtensionLogger, LazyLogger } from "./browser-logger";
export type { ExtensionLoggerOptions, LineFormat, LogLevel, LogLevelOrOff } from "./browser-logger";
export { fromVscodeLogLevel } from "./level";
export { toLocation } from "./location";
