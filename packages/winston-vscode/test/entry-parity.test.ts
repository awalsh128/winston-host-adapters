import { expect } from "chai";
import * as browserEntry from "../src/browser";
import * as nodeEntry from "../src/index";
import { LogLevel, Range, state, Uri, workspace } from "./vscode-stub";

/** Exports that build on Winston or its transports, so the browser entry leaves them out. */
const NODE_ONLY_EXPORTS = [
  "HostLogger",
  "OutputChannelTransport",
  "findNativeLazy",
  "outputChannelHost",
  "resetNativeLazy",
  "usesNativeLazy",
];

type Entry = typeof nodeEntry | typeof browserEntry;
type Logger = nodeEntry.ExtensionLogger | browserEntry.ExtensionLogger;

/** Runs a callsite against an entry's logger and returns the lines it wrote. */
function linesFrom(
  entry: Entry,
  callsite: (logger: Logger) => void,
  format?: (info: { message: unknown; [field: string]: unknown }) => string,
): [string, string][] {
  const logger = new entry.ExtensionLogger({ name: "Parity", format });
  const channel = state.lastChannel!;
  callsite(logger);
  const lines = [...channel.lines];
  logger.dispose();
  return lines;
}

describe("browser and Node entries", () => {
  beforeEach(() => {
    state.initialLevel = LogLevel.Info;
    workspace.workspaceFolders = [{ uri: Uri.file("/ws") }];
  });

  it("export the same names, apart from the Node-only ones", () => {
    const missing = Object.keys(nodeEntry).filter((name) => !(name in browserEntry));

    expect(missing.sort()).to.deep.equal(NODE_ONLY_EXPORTS);
  });

  const document = Uri.file("/ws/src/a.ts") as never;
  const callsites: [string, (logger: Logger) => void][] = [
    ["a message", (l) => l.info("message")],
    ["metadata", (l) => l.info("message", { requestId: 1 })],
    ["an error after the message", (l) => l.error("failed", new Error("boom"))],
    ["a function message with metadata", (l) => l.warn(() => "lazy", { requestId: 1 })],
    ["a lazy method", (l) => l.infoLazy(() => "lazy")],
    ["log()", (l) => l.log("warn", "message")],
    ["chained calls", (l) => l.info("one").warn("two")],
    ["a child logger", (l) => l.child({ requestId: 1 }).info("message")],
    ["a document logger", (l) => l.forDocument(document, new Range(2, 0, 6, 0) as never).info("message")],
    ["a document logger's child", (l) => l.forDocument(document).child({ requestId: 1 }).info("message")],
    ["setLevel()", (l) => l.setLevel("debug")],
    ["a disabled level", (l) => l.debug("hidden")],
  ];
  callsites.forEach(([name, callsite]) => {
    it(`write the same lines for ${name}`, () => {
      const nodeLines = linesFrom(nodeEntry, callsite);

      expect(linesFrom(browserEntry, callsite)).to.deep.equal(nodeLines);
    });
  });

  it("give a custom format the same metadata fields, with the call's over the child's", () => {
    const format = (info: { message: unknown; [field: string]: unknown }) =>
      `${info.message} ${info.component} ${info.requestId}`;
    const callsite = (l: Logger) =>
      l
        .child({ component: "api", requestId: 1 })
        .child({ component: "db" })
        .info("message", { requestId: 2 });

    const nodeLines = linesFrom(nodeEntry, callsite, format);

    expect(nodeLines).to.deep.equal([["info", "message db 2"]]);
    expect(linesFrom(browserEntry, callsite, format)).to.deep.equal(nodeLines);
  });
});

describe("browser entry", () => {
  let logger: browserEntry.ExtensionLogger;

  beforeEach(() => {
    state.initialLevel = LogLevel.Info;
    logger = new browserEntry.ExtensionLogger({ name: "Browser" });
  });

  afterEach(() => logger.dispose());

  it("writes an error in the metadata with its stack, after the message", () => {
    logger.error("failed", { error: new Error("boom") });

    expect(state.lastChannel!.lines[0][1]).to.match(/^failed\nError: boom\n\s+at /);
  });

  it("setLogLevel sets the logger's level", () => {
    browserEntry.setLogLevel(logger, "warn");

    expect(logger.level).to.equal("warn");
  });

  it("setFileLogging warns and returns undefined when given a file", () => {
    const result = logger.setFileLogging("logs/ext.log");

    expect(result).to.be.undefined;
    expect(state.lastChannel!.lines).to.deep.equal([
      ["warn", 'File logging is not available in web extensions, ignoring "logs/ext.log"'],
    ]);
  });

  it("setFileLogging writes nothing when file logging is off", () => {
    logger.setFileLogging(undefined);

    expect(state.lastChannel!.lines).to.be.empty;
  });

  it("DisposableBenchmark logs its message with the elapsed time on dispose", () => {
    const benchmark = new browserEntry.DisposableBenchmark(logger, () => ({
      level: "info",
      message: "Done",
    }));

    benchmark.dispose();

    expect(state.lastChannel!.lines[0][1]).to.match(/^Done \(\d+ms\)$/);
  });

  it("DisposableBenchmark does not call the lambda when the logger is silent", () => {
    let called = false;
    logger.setLevel("off");

    new browserEntry.DisposableBenchmark(logger, () => {
      called = true;
      return { level: "info", message: "Done" };
    }).dispose();

    expect(called).to.be.false;
  });
});
