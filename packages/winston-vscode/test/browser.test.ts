import { expect } from "chai";
import { ExtensionLogger, getLocation, LazyLogger } from "../src/browser";
import { LogLevel, Range, state, Uri, workspace } from "./vscode-stub";

describe("browser entry", () => {
  let logger: ExtensionLogger;
  const channel = () => state.lastChannel!;

  beforeEach(() => {
    state.initialLevel = LogLevel.Info;
    workspace.workspaceFolders = undefined;
    workspace.settings = {};
    logger = new ExtensionLogger({ name: "Browser" });
    channel().lines.length = 0;
  });

  afterEach(() => logger.dispose());

  describe("ExtensionLogger", () => {
    const levels = ["error", "warn", "info", "debug", "trace"] as const;

    levels.forEach((level) => {
      it(`${level} writes to the channel's ${level} method`, () => {
        logger.setLevel("trace");
        channel().lines.length = 0;

        logger[level](`${level} message`);

        expect(channel().lines).to.deep.equal([[level, `${level} message`]]);
      });
    });

    // Three points around the channel's level: just below it is dropped, exactly at it is kept, and
    // above it (more severe) is kept.
    it("drops lines less severe than the channel's level", () => {
      state.initialLevel = LogLevel.Warning;
      const warnLogger = new ExtensionLogger({ name: "Warn" });
      channel().lines.length = 0;

      warnLogger.info("below");
      warnLogger.warn("exact");
      warnLogger.error("above");

      expect(channel().lines).to.deep.equal([
        ["warn", "exact"],
        ["error", "above"],
      ]);
      warnLogger.dispose();
    });

    it("starts at the channel's level", () => {
      expect(logger.level).to.equal("info");
    });

    it("follows the channel's level changes", () => {
      channel().fireLogLevel(LogLevel.Debug);
      logger.debug("now visible");

      expect(logger.level).to.equal("debug");
      expect(channel().lines).to.deep.include(["debug", "now visible"]);
    });

    it("writes nothing when the channel is off", () => {
      channel().fireLogLevel(LogLevel.Off);
      logger.error("dropped");

      expect(channel().lines).to.be.empty;
    });

    it("sets the level and reports the change at info level", () => {
      logger.setLevel("debug");
      logger.debug("visible");

      expect(channel().lines).to.deep.equal([
        ["info", "Log level changed from 'info' to 'debug'"],
        ["debug", "visible"],
      ]);
    });

    it("writes nothing after setting the level to off", () => {
      logger.setLevel("off");
      logger.error("dropped");

      expect(logger.level).to.equal("off");
      expect(channel().lines).to.be.empty;
    });

    it("builds lazy messages only when the level is enabled", () => {
      let built = 0;
      const build = () => `built ${++built}`;

      logger.debugLazy(build);
      logger.infoLazy(build);

      expect(built).to.equal(1);
      expect(channel().lines).to.deep.equal([["info", "built 1"]]);
    });

    it("calls a function message only when the level is enabled", () => {
      let called = false;
      logger.setLevel("error");

      logger.trace(() => ((called = true), "hidden"));

      expect(called).to.be.false;
    });

    it("writes a function message's result", () => {
      logger.warn(() => "from a function");

      expect(channel().lines).to.deep.equal([["warn", "from a function"]]);
    });

    it("logLazy writes at the given level", () => {
      logger.logLazy("warn", () => "routed");

      expect(channel().lines).to.deep.equal([["warn", "routed"]]);
    });

    it("writes objects as indented JSON", () => {
      logger.info({ count: 2 });

      expect(channel().lines).to.deep.equal([["info", '{\n  "count": 2\n}']]);
    });

    it("writes errors with their stack", () => {
      logger.error(new Error("boom"));

      const [level, text] = channel().lines[0];
      expect(level).to.equal("error");
      expect(text).to.match(/^Error: boom\n\s+at /);
    });

    it("uses a custom format, which replaces the default line", () => {
      const custom = new ExtensionLogger({ name: "Custom", format: (info) => `<${info.message}>` });
      custom.info("x");

      expect(state.lastChannel!.lines).to.deep.equal([["info", "<x>"]]);
      custom.dispose();
    });

    it("reveals the channel only when asked", () => {
      expect(channel().shown).to.be.false;
      const shown = new ExtensionLogger({ name: "Shown", show: true });

      expect(channel().shown).to.be.true;
      shown.dispose();
    });

    it("logs its settings at debug level when created", () => {
      state.initialLevel = LogLevel.Debug;
      workspace.settings = { myExt: { logLevel: "verbose" } };
      const debugLogger = new ExtensionLogger({ name: "Debug", configSection: "myExt" });

      expect(channel().lines).to.deep.equal([
        [
          "debug",
          'Logger created\n  name: "Debug"\n  level: "debug"\n  show: false\n  format: default\n' +
            '  configSection: "myExt"',
        ],
        ["debug", 'Settings for "myExt":\n{\n  "logLevel": "verbose"\n}'],
      ]);
      debugLogger.dispose();
    });

    it("does not log its settings above debug level", () => {
      const quiet = new ExtensionLogger({ name: "Quiet", configSection: "myExt" });

      expect(state.lastChannel!.lines).to.be.empty;
      quiet.dispose();
    });

    it("replaces the level mapping", () => {
      state.initialLevel = LogLevel.Error;
      const mapped = new ExtensionLogger({ name: "Mapped", mapLevel: () => "trace" });

      expect(mapped.level).to.equal("trace");
      mapped.dispose();
    });

    it("stops following the channel and disposes it on dispose", () => {
      const ch = channel();
      logger.dispose();

      ch.fireLogLevel(LogLevel.Trace);

      expect(ch.disposed).to.be.true;
      expect(logger.level).to.equal("off");
    });

    it("drops lines logged after dispose", () => {
      const ch = channel();
      logger.dispose();
      ch.lines.length = 0;

      logger.error("after dispose");

      expect(ch.lines).to.be.empty;
    });
  });

  describe("forDocument", () => {
    beforeEach(() => {
      workspace.workspaceFolders = [{ uri: Uri.file("/ws") }];
    });

    // The same range rules as the Node entry's toLocation: 1-based lines, with a range that ends on
    // line 0 or stays on one line shown as a single line.
    const cases: [string, Range | undefined, string][] = [
      ["no range has no lines", undefined, "src/a.ts: "],
      ["a range over several lines shows both", new Range(2, 0, 6, 0), "src/a.ts[3:6]: "],
      ["a range on one line shows that line", new Range(4, 0, 4, 9), "src/a.ts[5]: "],
      ["a range ending on line 0 shows the start line", new Range(4, 0, 0, 0), "src/a.ts[5]: "],
    ];
    cases.forEach(([name, range, prefix]) => {
      it(`prefixes lines with the path, ${name}`, () => {
        const docLogger = logger.forDocument(Uri.file("/ws/src/a.ts") as never, range as never);

        docLogger.info("message");

        expect(channel().lines).to.deep.equal([["info", `${prefix}message`]]);
      });
    });

    it("prefixes lazy and function messages too", () => {
      const docLogger = logger.forDocument(Uri.file("/ws/src/a.ts") as never, new Range(2, 0, 6, 0) as never);

      docLogger.infoLazy(() => "lazy");
      docLogger.warn(() => "function");

      expect(channel().lines).to.deep.equal([
        ["info", "src/a.ts[3:6]: lazy"],
        ["warn", "src/a.ts[3:6]: function"],
      ]);
    });

    it("returns a logger that shares the level with its parent", () => {
      const docLogger = logger.forDocument(Uri.file("/ws/src/a.ts") as never);

      expect(docLogger).to.be.instanceOf(LazyLogger);
      channel().fireLogLevel(LogLevel.Warning);
      expect(docLogger.level).to.equal("warn");
    });

    it("passes the location to a custom format", () => {
      const custom = new ExtensionLogger({
        name: "Located",
        format: (info) => `${getLocation(info)?.path ?? "-"}|${info.message}`,
      });

      custom.forDocument(Uri.file("/ws/src/a.ts") as never).info("x");
      custom.info("y");

      expect(state.lastChannel!.lines).to.deep.equal([
        ["info", "src/a.ts|x"],
        ["info", "-|y"],
      ]);
      custom.dispose();
    });
  });
});
