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
export interface LineInfo {
  level: LogLevel;
  message: string;
  location?: ReturnType<typeof toLocation>;
  /** Metadata passed with the message, then the logger's `child()` metadata, in order. */
  meta: readonly unknown[];
}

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

/**
 * Formats one metadata value for the end of a line: strings as is, and other values as compact JSON
 * on one line. Errors keep their stack, as they do in the message.
 */
function toMetaText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Error) {
    return toLogText(value);
  }

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * The default line format: the location's path and lines as a prefix, then the message text, then
 * each metadata value, separated by spaces.
 */
function defaultFormat(info: LineInfo): string {
  const location = info.location;
  const prefix = location ? `${location.path}${rangeText(location)}: ` : "";
  return [`${prefix}${info.message}`, ...info.meta.map(toMetaText)].join(" ");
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
 * Metadata after the message is written at the end of the line as compact JSON, and `child()` adds
 * metadata to every line its logger writes. Not included, unlike the Node entry: custom transports,
 * Winston formats and file logging. A line's message is converted to text first (see `toLogText`).
 */
export class LazyLogger {
  /** Creates a logger over shared state, with an optional location and metadata for every line it writes. */
  constructor(
    protected readonly state: LoggerState,
    private readonly location?: ReturnType<typeof toLocation>,
    private readonly childMeta: readonly unknown[] = [],
  ) {}

  /**
   * Creates a logger that adds `meta` to every line it writes, after the metadata of each call.
   * Children of children keep the metadata of every level above them.
   */
  child(meta: Record<string, unknown>): LazyLogger {
    return new LazyLogger(this.state, this.location, [...this.childMeta, meta]);
  }

  /** The level lines are logged at, or `"off"` when they are silenced. */
  get level(): LogLevelOrOff {
    return this.state.level;
  }

  /** Logs at error level. Metadata after the message is written at the end of the line. */
  error(message: unknown, ...meta: unknown[]): void {
    this.write("error", message, meta);
  }

  /** Logs at warn level. Metadata after the message is written at the end of the line. */
  warn(message: unknown, ...meta: unknown[]): void {
    this.write("warn", message, meta);
  }

  /** Logs at info level. Metadata after the message is written at the end of the line. */
  info(message: unknown, ...meta: unknown[]): void {
    this.write("info", message, meta);
  }

  /** Logs at debug level. Metadata after the message is written at the end of the line. */
  debug(message: unknown, ...meta: unknown[]): void {
    this.write("debug", message, meta);
  }

  /** Logs at trace level. Metadata after the message is written at the end of the line. */
  trace(message: unknown, ...meta: unknown[]): void {
    this.write("trace", message, meta);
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
  private write(level: LogLevel, message: unknown, meta: unknown[]): void {
    if (!this.isEnabled(level)) {
      return;
    }

    const value = typeof message === "function" ? (message as () => unknown)() : message;
    const text = this.state.format({
      level,
      message: toLogText(value),
      location: this.location,
      meta: [...meta, ...this.childMeta],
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

  /** Sets the level, as `setLevel()` does. The browser entry has no transports, so there is nothing else to set. */
  setLogLevel(level: LogLevelOrOff): void {
    this.setLevel(level);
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
