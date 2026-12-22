/**
 * Fixture extension that uses winston-vscode the way a real extension does, in desktop and web VS Code. The
 * printf-style wrapper and the level setting follow vscode-shellcheck.
 */
import {
  DisposableBenchmark,
  ExtensionLogger,
  defaultFormat,
  setLogLevel,
  type LogLevelOrOff,
} from "@awalsh128/winston-vscode";
import * as vscode from "vscode";
import { formatMessage } from "./format-message";

const CONFIG_SECTION = "winstonVscodeFixture";

/** The logger level for each value of the `logLevel` setting. */
const LEVEL_BY_SETTING: ReadonlyMap<string, LogLevelOrOff> = new Map([
  ["trace", "trace"],
  ["debug", "debug"],
  ["info", "info"],
  ["warn", "warn"],
  ["error", "error"],
  ["none", "off"],
  ["off", "off"],
]);

/** What the extension exports to the tests. */
export interface FixtureApi {
  /** The folder VS Code keeps the extension's channels in, one log file each. */
  logUri: vscode.Uri;
  /** The extension's own logger, whose level follows the `logLevel` setting. */
  logger: ExtensionLogger;
  /** Creates a logger with a channel of its own, which ignores the `logLevel` setting. */
  createLogger(channelName: string): ExtensionLogger;
  scanDocument(logger: ExtensionLogger, uri: vscode.Uri): void;
  /** Logs a printf-style message at info level. */
  info(logger: ExtensionLogger, format: string, ...args: unknown[]): void;
  setLevel(logger: ExtensionLogger, level: LogLevelOrOff): void;
}

export function activate(context: vscode.ExtensionContext): FixtureApi {
  const logger = createLogger(context, context.extension.packageJSON.displayName);
  applyLevelSetting(logger);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${CONFIG_SECTION}.logLevel`)) {
        applyLevelSetting(logger);
      }
    }),
  );
  return {
    logUri: context.logUri,
    logger,
    createLogger: (channelName) => createLogger(context, channelName),
    scanDocument,
    info: (target, format, ...args) => target.info(formatMessage(format, ...args)),
    setLevel: setLogLevel,
  };
}

function createLogger(context: vscode.ExtensionContext, channelName: string): ExtensionLogger {
  const logger = new ExtensionLogger({
    name: channelName,
    configSection: CONFIG_SECTION,
    format: (info) => (info.scanId ? `(${info.scanId}) ${defaultFormat(info)}` : defaultFormat(info)),
  });
  context.subscriptions.push(logger);
  return logger;
}

function applyLevelSetting(logger: ExtensionLogger): void {
  const setting = vscode.workspace.getConfiguration(CONFIG_SECTION).get("logLevel", "info");
  logger.setLevel(LEVEL_BY_SETTING.get(setting) ?? "info");
}

/** Logs with every kind of call an extension makes: metadata, lazy, child, document and benchmark. */
function scanDocument(logger: ExtensionLogger, uri: vscode.Uri): void {
  const benchmark = new DisposableBenchmark(logger, () => ({ level: "info", message: "Scan finished" }));
  try {
    logger.info(() => `Scanning ${vscode.workspace.asRelativePath(uri)}`);
    logger.child({ scanId: "scan-1" }).info("Scan started");
    logger.forDocument(uri, new vscode.Range(2, 0, 6, 0)).warn("Block is not sorted");
    logger.error("Fix failed", { error: new Error("file is read-only") });
  } finally {
    benchmark.dispose();
  }
}
