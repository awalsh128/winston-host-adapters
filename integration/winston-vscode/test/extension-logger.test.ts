import { config, expect } from "chai";
import * as vscode from "vscode";
import type { FixtureApi } from "../src/extension";

const FIXTURE_ID = "awalsh128-test.winston-vscode-fixture";
const POLL_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 50;
/** Differs from the setting's default, so the default can't pass for it. */
const LEVEL_AT_ACTIVATION = "warn";

// Shows a channel's whole text when an assertion on it fails.
config.truncateThreshold = 0;

const isWeb = vscode.env.uiKind === vscode.UIKind.Web;

let fixture: FixtureApi;

/** Polls until `read` returns a value, and fails with `describeState()` when it never does. */
async function poll<T>(
  read: () => T | undefined | Promise<T | undefined>,
  describeState: () => string,
): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }

    if (Date.now() > deadline) {
      throw new Error(`Timed out. ${describeState()}`);
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Reads a file as text, or returns an empty string while it doesn't exist. */
async function readFileIfPresent(uri: vscode.Uri): Promise<string> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
      return "";
    }

    throw error;
  }
}

/**
 * Reads what a channel shows, once it contains `marker`. It reads the log file behind the channel, which is what
 * the Output panel displays: the panel itself can take over 20 seconds to work in an unfocused window.
 */
async function readChannel(channel: vscode.LogOutputChannel, marker: string): Promise<string> {
  const logFile = vscode.Uri.joinPath(fixture.logUri, `${channel.name}.log`);
  let text = "";
  return poll(
    async () => {
      text = (await readFileIfPresent(logFile)).replaceAll("\r\n", "\n");
      return text.includes(marker) ? text : undefined;
    },
    () => `No "${marker}" in channel "${channel.name}": ${text}`,
  );
}

/** Changes the fixture's `logLevel` in the user settings, which exist before the web workspace is ready. */
async function updateLevelSetting(setting: string): Promise<void> {
  await vscode.workspace
    .getConfiguration("winstonVscodeFixture")
    .update("logLevel", setting, vscode.ConfigurationTarget.Global);
}

/** Sets the level that channels follow, with the command VS Code provides to extension tests. */
async function setChannelLevel(level: "info" | "debug"): Promise<void> {
  await vscode.commands.executeCommand("_extensionTests.setLogLevel", level);
}

describe(`winston-vscode in ${isWeb ? "web" : "desktop"} VS Code`, () => {
  let documentUri: vscode.Uri;
  let levelAfterActivation: string;

  /** The level of the extension's own logger. */
  const readLevel = () => (fixture.logger.silent ? "off" : fixture.logger.level);

  before(async () => {
    const extension = vscode.extensions.getExtension<FixtureApi>(FIXTURE_ID);
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!extension || !folder) {
      throw new Error("VS Code did not load the fixture extension and its workspace");
    }

    documentUri = vscode.Uri.joinPath(folder.uri, "src/app.ts");
    await updateLevelSetting(LEVEL_AT_ACTIVATION);
    fixture = await extension.activate();
    levelAfterActivation = readLevel();
  });

  describe("logging a scan", () => {
    let channelText: string;

    before(async () => {
      const logger = fixture.createLogger("scan");

      fixture.scanDocument(logger, documentUri);

      channelText = await readChannel(logger.outputChannel, "Scan finished");
    });

    const expectedLines = [
      { call: "a lazy message", line: /^\S+ \S+ \[info\] Scanning src\/app\.ts$/m },
      { call: "a child logger's metadata", line: /^\S+ \S+ \[info\] \(scan-1\) Scan started$/m },
      { call: "a document logger", line: /^\S+ \S+ \[warning\] src\/app\.ts\[3:6\]: Block is not sorted$/m },
      {
        // The Node entry dumps the whole record, and the browser entry writes the message, then the error.
        call: "error metadata",
        line: /^\S+ \S+ \[error\] (?=[^]*Fix failed)(?=[^]*Error: file is read-only\n\s+at )/m,
      },
      { call: "a disposed benchmark", line: /^\S+ \S+ \[info\] Scan finished \(\d+ms\)$/m },
    ];
    for (const { call, line } of expectedLines) {
      it(`shows the line of ${call}`, () => {
        expect(channelText).to.match(line);
      });
    }

    it("hides the settings while the channel is at info", () => {
      expect(channelText).not.to.include("Settings for");
    });
  });

  it("shows a printf-style message as its wrapper formatted it", async () => {
    const logger = fixture.createLogger("printf");

    fixture.info(logger, "%s: %O (%d%%)", "src/app.ts", { line: 3 }, 50);

    const text = await readChannel(logger.outputChannel, "src/app.ts");
    expect(text).to.match(/\[info\] src\/app\.ts: \{"line":3\} \(50%\)$/m);
  });

  describe("logLevel setting", () => {
    /** Changes the setting and waits until the extension has applied it. */
    async function changeSetting(setting: string, expectedLevel: string): Promise<void> {
      await updateLevelSetting(setting);
      await poll(
        () => (readLevel() === expectedLevel ? expectedLevel : undefined),
        () => `Setting "${setting}" left the logger at "${readLevel()}", not "${expectedLevel}"`,
      );
    }

    it("is applied on activation", () => {
      expect(levelAfterActivation).to.equal(LEVEL_AT_ACTIVATION);
    });

    const cases = [
      { setting: "trace", level: "trace" },
      { setting: "debug", level: "debug" },
      { setting: "info", level: "info" },
      { setting: "warn", level: "warn" },
      { setting: "error", level: "error" },
      { setting: "none", level: "off" },
      { setting: "off", level: "off" },
    ];
    for (const { setting, level } of cases) {
      it(`changes the level to ${level} for "${setting}"`, async () => {
        const otherLevel = level === "info" ? "warn" : "info";
        await changeSetting(otherLevel, otherLevel);

        await changeSetting(setting, level);

        expect(readLevel()).to.equal(level);
      });
    }

    it("drops every line while it is off", async () => {
      await changeSetting("off", "off");

      fixture.logger.error("dropped while off");
      await changeSetting("info", "info");
      fixture.logger.info("back on");

      const text = await readChannel(fixture.logger.outputChannel, "back on");
      expect(text).not.to.include("dropped while off");
    });
  });

  describe("channel level", () => {
    afterEach(() => setChannelLevel("info"));

    it("shows the configSection settings when the channel is at debug", async () => {
      await setChannelLevel("debug");

      const logger = fixture.createLogger("settings");

      const text = await readChannel(logger.outputChannel, "greeting");
      expect(text).to.match(/\[debug\] Settings for "winstonVscodeFixture":\n\{\n[^}]*"greeting": "hello"/);
    });

    it("follows the channel when its level changes", async () => {
      const logger = fixture.createLogger("follow");

      await setChannelLevel("debug");

      const level = await poll(
        () => (logger.level === "debug" ? logger.level : undefined),
        () => `The logger is at ${logger.level}`,
      );
      expect(level).to.equal("debug");
    });

    it("setLogLevel(error) drops less severe lines", async () => {
      const logger = fixture.createLogger("error-only");

      fixture.setLevel(logger, "error");
      logger.warn("dropped");
      logger.error("kept");

      const text = await readChannel(logger.outputChannel, "kept");
      expect(text).not.to.include("dropped");
    });

    // Known limit: the channel filters by its own level, which an extension can't change.
    it("setLogLevel(debug) shows no debug lines while the channel is at info", async () => {
      const logger = fixture.createLogger("known-limit");

      fixture.setLevel(logger, "debug");
      logger.debug("hidden by the channel");
      logger.info("after the debug line");

      const text = await readChannel(logger.outputChannel, "after the debug line");
      expect(logger.isLevelEnabled("debug")).to.equal(true);
      expect(text).not.to.include("hidden by the channel");
    });
  });

  if (isWeb) {
    it("runs without Node's process", () => {
      expect(typeof process).to.equal("undefined");
    });

    it("setFileLogging() warns and returns undefined", async () => {
      const logger = fixture.createLogger("file");

      const filename = logger.setFileLogging("logs/fixture.log");

      expect(filename).to.equal(undefined);
      await readChannel(logger.outputChannel, "[warning] File logging is not available in web extensions");
    });
  } else {
    it("setFileLogging() writes lines to a file in the workspace", async () => {
      const logger = fixture.createLogger("file");

      const filename = logger.setFileLogging("logs/fixture.log");
      logger.info("written to the file");

      const fileUri = vscode.Uri.joinPath(documentUri, "../../logs/fixture.log");
      expect(filename).to.equal(fileUri.fsPath);
      await poll(
        async () => {
          const contents = await readFileIfPresent(fileUri);
          return /^\S+ \[info\] written to the file$/m.test(contents) ? contents : undefined;
        },
        () => `No line in ${filename}`,
      );
    });
  }
});
