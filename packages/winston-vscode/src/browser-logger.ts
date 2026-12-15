import type { TransformableInfo } from "logform";
import * as vscode from "vscode";
import { fromVscodeLogLevel } from "./level";
import { toLocation } from "./location";

/**
 * Log levels, the same set as a VS Code `LogOutputChannel`. The browser entry logs without Winston,
 * so these are its own; they match the Node entry's.
 */
export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

/** A level, or `"off"`, which silences a logger. */
export type LogLevelOrOff = LogLevel | "off";

/** Severity of each level; lower is more severe, as in Winston. */
const SEVERITY: Readonly<Record<LogLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

/** What a line format gets: the level, the message text, and the location the line is about, if any. */
export type LineInfo = TransformableInfo & { location?: ReturnType<typeof toLocation> };

/** Formats one line of the output channel. */
export type LineFormat = (info: LineInfo) => string;

/** Options for `ExtensionLogger` in the browser entry. */
export interface ExtensionLoggerOptions {
  /** Output channel name, usually the extension's display name. */
  name: string;
  /** Reveals the output channel when the logger is created. Defaults to false. */
  show?: boolean;
  /**
   * Formats each line. Defaults to the location prefix and the message text. A custom format
   * replaces the whole line, so it adds the location itself when it wants it.
   */
  format?: LineFormat;
  /**
   * The extension's configuration section, such as `"myExt"`. When set, the section's settings are
   * logged at debug level when the logger is created.
   */
  configSection?: string;
  /** Maps the channel's VS Code level to a logger level. Defaults to `fromVscodeLogLevel`. */
  mapLevel?: (level: vscode.LogLevel) => LogLevelOrOff;
}

/** The state a logger and its document loggers share: where lines go and at which level. */
interface LoggerState {
  /** The level lines are logged at; `"off"` silences them. */
  level: LogLevelOrOff;
  readonly outputChannel: vscode.LogOutputChannel;
  readonly format: LineFormat;
}

/**
 * Formats a logged value as text: strings as is, errors with their stack, and other values as
 * indented JSON. Values JSON cannot write fall back to `String()`.
 *
 * This is not `util.inspect`, which the Node entry uses, so objects print as JSON here.
 */
export function toLogText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }

  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Formats a location's lines as `[3]` or `[3:7]`, as the shared base's `rangeText` does. Copied
 * here because the base imports Winston. Returns an empty string when there is no line.
 */
function rangeText(location: { line?: number; endLine?: number }): string {
  if (location.line === undefined) {
    return "";
  }

  if (location.endLine === undefined || location.endLine === location.line) {
    return `[${location.line}]`;
  }

  return `[${location.line}:${location.endLine}]`;
}

/** The default line format: the location's path and lines as a prefix, then the message text. */
function defaultFormat(info: LineInfo): string {
  const location = info.location;
  const prefix = location ? `${location.path}${rangeText(location)}: ` : "";
  return `${prefix}${info.message}`;
}

/**
 * Logger that writes lines to a VS Code `LogOutputChannel`, with lazy logging. It has no Winston
 * under it, so it works in web extensions (vscode.dev, github.dev).
 *
 * The level methods take a message, or a function that returns one. A function is called only when
 * the level is enabled, so building an expensive message costs nothing otherwise:
 *
 * ```ts
 * logger.debug(() => `Response:\n${JSON.stringify(response, null, 2)}`);
 * ```
 *
 * Not included, unlike the Node entry: custom transports, `child()`, Winston formats and file
 * logging. Extra arguments after the message are not written. A line's message is converted to
 * text first (see `toLogText`).
 */
export class LazyLogger {
  /** Creates a logger over shared state, with an optional location for every line it writes. */
  constructor(
    protected readonly state: LoggerState,
    private readonly location?: ReturnType<typeof toLocation>,
  ) {}

  /** The level lines are logged at, or `"off"` when they are silenced. */
  get level(): LogLevelOrOff {
    return this.state.level;
  }

  /** Logs at error level. */
  error(message: unknown): void {
    this.write("error", message);
  }

  /** Logs at warn level. */
  warn(message: unknown): void {
    this.write("warn", message);
  }

  /** Logs at info level. */
  info(message: unknown): void {
    this.write("info", message);
  }

  /** Logs at debug level. */
  debug(message: unknown): void {
    this.write("debug", message);
  }

  /** Logs at trace level. */
  trace(message: unknown): void {
    this.write("trace", message);
  }

  /** Logs at error level, building the message only when the level is enabled. */
  errorLazy(getMessage: () => string): void {
    this.logLazy("error", getMessage);
  }

  /** Logs at warn level, building the message only when the level is enabled. */
  warnLazy(getMessage: () => string): void {
    this.logLazy("warn", getMessage);
  }

  /** Logs at info level, building the message only when the level is enabled. */
  infoLazy(getMessage: () => string): void {
    this.logLazy("info", getMessage);
  }

  /** Logs at debug level, building the message only when the level is enabled. */
  debugLazy(getMessage: () => string): void {
    this.logLazy("debug", getMessage);
  }

  /** Logs at trace level, building the message only when the level is enabled. */
  traceLazy(getMessage: () => string): void {
    this.logLazy("trace", getMessage);
  }

  /** Logs at the given level, building the message only when the level is enabled. */
  logLazy(level: LogLevel, getMessage: () => string): void {
    this[level](getMessage);
  }

  /** Writes a message, or the result of a function message, if the level is enabled. */
  private write(level: LogLevel, message: unknown): void {
    if (!this.isEnabled(level)) {
      return;
    }

    const value = typeof message === "function" ? (message as () => unknown)() : message;
    const text = this.state.format({
      level,
      message: toLogText(value),
      location: this.location,
    });
    this.state.outputChannel[level](text);
  }

  /** Whether lines at `level` are logged: the level is set, and `level` is at least as severe. */
  private isEnabled(level: LogLevel): boolean {
    const current = this.state.level;
    return current !== "off" && SEVERITY[level] <= SEVERITY[current];
  }
}

/**
 * Logger for a VS Code extension, writing to its own log output channel, without Winston.
 *
 * The level follows the channel's level, so users can change it at runtime with "Developer: Set Log
 * Level..." or at startup with `--log=<publisher>.<name>:<level>`.
 */
export class ExtensionLogger extends LazyLogger implements vscode.Disposable {
  /** The output channel the logger writes to. */
  readonly outputChannel: vscode.LogOutputChannel;
  private readonly levelSubscription: vscode.Disposable;

  /** Creates the output channel and a logger that writes to it. */
  constructor(options: ExtensionLoggerOptions) {
    const outputChannel = vscode.window.createOutputChannel(options.name, { log: true });
    const mapLevel = options.mapLevel ?? fromVscodeLogLevel;
    const state: LoggerState = {
      level: mapLevel(outputChannel.logLevel),
      outputChannel,
      format: options.format ?? defaultFormat,
    };
    super(state);
    this.outputChannel = outputChannel;
    this.levelSubscription = outputChannel.onDidChangeLogLevel((level) => {
      state.level = mapLevel(level);
    });
    if (options.show) {
      outputChannel.show(true);
    }

    this.logSettings(options);
  }

  /**
   * Sets the level. `"off"` silences the logger until another level is set or the channel's level
   * changes.
   */
  setLevel(level: LogLevelOrOff): void {
    const previous = this.state.level;
    this.state.level = level;
    if (level !== "off" && previous !== level) {
      this.info(`Log level changed from '${previous}' to '${level}'`);
    }
  }

  /**
   * Creates a logger whose lines are prefixed with a document's workspace-relative path and an
   * optional line range, such as `src/a.ts[3:7]: message`.
   */
  forDocument(uri: vscode.Uri, range?: vscode.Range): LazyLogger {
    return new LazyLogger(this.state, toLocation(uri, range));
  }

  /**
   * Stops following the channel's level, disposes the channel and silences the logger, so lines
   * logged afterwards are dropped.
   */
  dispose(): void {
    this.levelSubscription.dispose();
    this.state.level = "off";
    this.outputChannel.dispose();
  }

  /** Logs the logger's options and, when a section is given, the extension's settings. */
  private logSettings(options: ExtensionLoggerOptions): void {
    this.debugLazy(
      () =>
        `Logger created\n  name: "${options.name}"\n  level: "${this.level}"\n` +
        `  show: ${options.show ?? false}\n  format: ${options.format ? "custom" : "default"}\n` +
        `  configSection: ${options.configSection === undefined ? "none" : `"${options.configSection}"`}`,
    );
    const section = options.configSection;
    if (section) {
      // JSON drops the configuration object's methods (get, has, inspect, update).
      this.debugLazy(
        () =>
          `Settings for "${section}":\n` +
          JSON.stringify(vscode.workspace.getConfiguration(section), null, 2),
      );
    }
  }
}
