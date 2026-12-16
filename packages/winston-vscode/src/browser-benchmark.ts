import type * as vscode from "vscode";
import type { LazyLogger, LogLevel } from "./browser-logger";

/** Simple stopwatch to measure elapsed time. */
export class Benchmark {
  private readonly startTime = performance.now();

  /** Gets the elapsed time since creation in milliseconds. */
  getDelta(): number {
    return performance.now() - this.startTime;
  }

  /** Gets the elapsed time since creation as text, such as `42ms`. */
  getDeltaAsText(): string {
    return `${this.getDelta().toFixed(0)}ms`;
  }
}

/** What a `DisposableBenchmark` logs when it is disposed: the level and the line without the delta. */
export interface BenchmarkLog {
  /** The level to log at. */
  level: LogLevel;
  /** The message; the elapsed time is appended to it. */
  message: string;
}

/**
 * Stopwatch that logs the elapsed time when it is disposed. The lambda runs only on disposal, and
 * only when the logger is not silent.
 */
export class DisposableBenchmark extends Benchmark implements vscode.Disposable {
  /**
   * @param logger The logger to write to.
   * @param getLog Returns the level and message to log; called when the benchmark is disposed.
   */
  constructor(
    private readonly logger: LazyLogger,
    private readonly getLog: () => BenchmarkLog,
  ) {
    super();
  }

  /** Logs the lambda's message at its level, followed by the elapsed time. */
  dispose(): void {
    if (this.logger.silent) {
      return;
    }

    const { level, message } = this.getLog();
    this.logger.logLazy(level, () => `${message} (${this.getDeltaAsText()})`);
  }
}
