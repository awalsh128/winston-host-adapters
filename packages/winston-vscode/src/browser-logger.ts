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

/** Level priorities; lower is more severe. */
export const LOG_LEVELS: Readonly<Record<LogLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

/** Whether a string is one of the logger's levels. */
export function isLogLevel(level: string): level is LogLevel {
  return Object.hasOwn(LOG_LEVELS, level);
}

/**
 * What a line format gets, the same shape as in the Node entry: the level, the message as it was
 * logged, and the metadata of the call and its child loggers as further fields.
 */
export interface LineInfo {
  level: string;
  message: unknown;
  [field: string]: unknown;
}

/** Formats one line of the output channel. */
export type LineFormat = (info: LineInfo) => string;

/** Options for `ExtensionLogger` in the browser entry. */
export interface ExtensionLoggerOptions {
  /** Output channel name, usually the extension's display name. */
  name: string;
  /** Reveals the output channel when the logger is created. Defaults to false. */
  show?: boolean;
  /** Formats the message body of each line. Defaults to `defaultFormat`. */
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

/** An error's stack, which starts with its name and message, or those two when it has no stack. */
function errorText(error: Error): string {
  return error.stack ?? `${error.name}: ${error.message}`;
}

/**
 * Formats a logged value as text: strings as is, errors with their stack, and other values as
 * indented JSON. Values JSON cannot write fall back to `String()`.
 *
 * The Node entry uses `util.inspect`, so objects look different there.
 */
export function toLogText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Error) {
    return errorText(value);
  }

  // JSON writes an error as `{}`, so nested ones are replaced by their text.
  const replaceErrors = (_key: string, field: unknown) => (field instanceof Error ? errorText(field) : field);
  try {
    return JSON.stringify(value, replaceErrors, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

type DocumentLocation = ReturnType<typeof toLocation>;

/**
 * Formats a location's lines, such as `[3]` or `[3:7]`. Returns an empty string when there is no
 * location or it has no line.
 */
export function rangeText(location?: Pick<DocumentLocation, "line" | "endLine">): string {
  if (location?.line === undefined) {
    return "";
  }

  if (location.endLine === undefined || location.endLine === location.line) {
    return `[${location.line}]`;
  }

  return `[${location.line}:${location.endLine}]`;
}

/** The location that `forDocument()` loggers attach to each line, if any. */
export function getLocation(info: LineInfo): DocumentLocation | undefined {
  const location = info.location as DocumentLocation | undefined;
  return location && typeof location.path === "string" ? location : undefined;
}

/** Message format without the location prefix. An `error` in the metadata follows the message. */
export function plainFormat(info: LineInfo): string {
  const message = toLogText(info.message);
  return info.error ? `${message}\n${toLogText(info.error)}` : message;
}

/**
 * Default message format: the message, prefixed with its location's path and lines when the logger
 * was made with one. Metadata other than `error` is left to custom formats, as in the Node entry.
 */
export function defaultFormat(info: LineInfo): string {
  const location = getLocation(info);
  const prefix = location ? `${location.path}${rangeText(location)}: ` : "";
  return `${prefix}${plainFormat(info)}`;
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
 * Metadata after the message, and metadata added by `child()`, reaches the format as fields of its
 * `info`. Only the parts of Winston's logger that make sense without transports are here.
 */
export class LazyLogger {
  /** Metadata added to every line, from this logger and the ones it is a child of. */
  private defaultMeta: object = {};

  /** Creates a logger over state it shares with its children. */
  constructor(protected readonly state: LoggerState) {}

  /** The level lines are logged at, or `"off"` when they are silenced. */
  get level(): LogLevelOrOff {
    return this.state.level;
  }

  /** Whether the logger is silenced. */
  get silent(): boolean {
    return this.state.level === "off";
  }

  /** Whether lines at `level` are logged. */
  isLevelEnabled(level: LogLevel): boolean {
    const current = this.state.level;
    return current !== "off" && LOG_LEVELS[level] <= LOG_LEVELS[current];
  }

  /**
   * Sets the level, for this logger and every logger that shares its channel. `"off"` silences them
   * until another level is set or the channel's level changes.
   */
  setLevel(level: LogLevelOrOff): void {
    const previous = this.state.level;
    this.state.level = level;
    if (level !== "off" && previous !== level) {
      this.info(`Log level changed from '${previous}' to '${level}'`);
    }
  }

  /** Creates a child logger that adds `meta` to every line it logs. */
  child(meta: object): this {
    const child = Object.create(this) as this;
    child.defaultMeta = { ...this.defaultMeta, ...meta };
    return child;
  }

  /**
   * Logs a message, or the result of a function that is called only when the level is enabled.
   *
   * As in Winston, the first metadata argument's fields become fields of the format's `info`, and
   * its `message`, such as an error's, is appended to the logged one.
   */
  log(level: LogLevel, message: unknown, ...meta: unknown[]): this {
    if (!this.isLevelEnabled(level)) {
      return this;
    }

    const logged: unknown = typeof message === "function" ? message() : message;
    const [first] = meta;
    const fields: { message?: unknown } = typeof first === "object" && first !== null ? first : {};
    const info: LineInfo = {
      ...this.defaultMeta,
      ...fields,
      level,
      message: fields.message ? `${toLogText(logged)} ${toLogText(fields.message)}` : logged,
    };
    this.state.outputChannel[level](this.state.format(info));
    return this;
  }

  /** Logs at error level. */
  error(message: unknown, ...meta: unknown[]): this {
    return this.log("error", message, ...meta);
  }

  /** Logs at warn level. */
  warn(message: unknown, ...meta: unknown[]): this {
    return this.log("warn", message, ...meta);
  }

  /** Logs at info level. */
  info(message: unknown, ...meta: unknown[]): this {
    return this.log("info", message, ...meta);
  }

  /** Logs at debug level. */
  debug(message: unknown, ...meta: unknown[]): this {
    return this.log("debug", message, ...meta);
  }

  /** Logs at trace level. */
  trace(message: unknown, ...meta: unknown[]): this {
    return this.log("trace", message, ...meta);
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
    this.log(level, getMessage);
  }
}

/** Sets a logger's level; `"off"` silences it until another level is set. */
export function setLogLevel(logger: LazyLogger, level: LogLevelOrOff): void {
  logger.setLevel(level);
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
   * Does nothing but log a warning when a file is given: web extensions have no local file system.
   * It is here so code shared with the Node entry can call it.
   *
   * @returns Always undefined, the Node entry's result when file logging is off.
   */
  setFileLogging(filepath?: string, _baseDir?: string): string | undefined {
    if (filepath?.trim()) {
      this.warn(`File logging is not available in web extensions, ignoring "${filepath}"`);
    }

    return undefined;
  }

  /**
   * Creates a logger whose lines are prefixed with a document's workspace-relative path and an
   * optional line range, such as `src/a.ts[3:7]: message`.
   */
  forDocument(uri: vscode.Uri, range?: vscode.Range): LazyLogger {
    return this.child({ location: toLocation(uri, range) });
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
