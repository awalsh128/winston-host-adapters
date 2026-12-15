import { expect } from "chai";
import { ExtensionLogger } from "../src/browser";
import { LogLevel, state } from "./vscode-stub";

describe("browser entry metadata and child loggers", () => {
  let logger: ExtensionLogger;
  const channel = () => state.lastChannel!;

  beforeEach(() => {
    state.initialLevel = LogLevel.Info;
    logger = new ExtensionLogger({ name: "Browser meta" });
    logger.setLevel("trace");
    channel().lines.length = 0;
  });

  afterEach(() => logger.dispose());

  it("writes metadata after the message as compact JSON, one value each", () => {
    logger.info("msg", { requestId: 1 }, "extra");

    expect(channel().lines).to.deep.equal([["info", 'msg {"requestId":1} extra']]);
  });

  it("writes a message with no metadata as before", () => {
    logger.info("plain");

    expect(channel().lines).to.deep.equal([["info", "plain"]]);
  });

  it("writes an error in the metadata with its stack", () => {
    logger.error("failed", new Error("boom"));

    const [[, text]] = channel().lines;
    expect(text).to.match(/^failed Error: boom/);
  });

  it("writes metadata with a lazy message", () => {
    logger.debug(() => "lazy", { a: 1 });

    expect(channel().lines).to.deep.equal([["debug", 'lazy {"a":1}']]);
  });

  it("child adds its metadata to every line, after each call's metadata", () => {
    const child = logger.child({ component: "api" });

    child.info("start", { n: 1 });

    expect(channel().lines).to.deep.equal([["info", 'start {"n":1} {"component":"api"}']]);
  });

  it("a child of a child keeps the metadata of each level above it, in order", () => {
    const grandchild = logger.child({ component: "api" }).child({ step: 2 });

    grandchild.warn("x");

    expect(channel().lines).to.deep.equal([["warn", 'x {"component":"api"} {"step":2}']]);
  });

  it("child shares the level with its parent", () => {
    const child = logger.child({ component: "api" });
    logger.setLevel("warn");
    channel().lines.length = 0;

    child.info("hidden");

    expect(channel().lines).to.deep.equal([]);
  });

  it("setLogLevel sets the level, as setLevel does", () => {
    logger.setLogLevel("warn");
    channel().lines.length = 0;

    logger.info("hidden");
    logger.warn("shown");

    expect(logger.level).to.equal("warn");
    expect(channel().lines).to.deep.equal([["warn", "shown"]]);
  });
});
