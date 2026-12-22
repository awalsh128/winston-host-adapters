/**
 * Runs the fixture extension's tests in desktop and web VS Code, with winston-vscode installed from its
 * `npm pack` tarball, so they cover the files that would ship.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { runTests as runDesktopTests } from "@vscode/test-electron";
import { runTests as runWebTests } from "@vscode/test-web";
import * as esbuild from "esbuild";

const fixtureDir = import.meta.dirname;
const repoDir = path.resolve(fixtureDir, "../..");
const distDir = path.join(fixtureDir, "dist");
const tarballDir = path.join(distDir, "tarballs");
// A copy, because the file logging test writes to the workspace.
const workspaceDir = path.join(distDir, "workspace");

function run(command, args, cwd = fixtureDir) {
  console.log(`> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function prepareDist() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(tarballDir, { recursive: true });
  cpSync(path.join(fixtureDir, "workspace"), workspaceDir, { recursive: true });
}

/** Packs winston-vscode and its base, and installs both, since their placeholder version isn't on npm. */
function installPackedPackages() {
  // Packing also builds. Workspaces pack in the given order, and winston-vscode needs winston-host's dist/.
  const workspaces = ["packages/winston-host", "packages/winston-vscode"];
  const workspaceArgs = workspaces.flatMap((workspace) => ["--workspace", workspace]);
  run("npm", ["pack", "--silent", ...workspaceArgs, "--pack-destination", tarballDir], repoDir);

  // The version never changes, so npm could keep the files of an earlier run.
  rmSync(path.join(fixtureDir, "node_modules/@awalsh128"), { recursive: true, force: true });
  const tarballs = readdirSync(tarballDir).map((name) => path.join(tarballDir, name));
  run("npm", ["install", "--no-save", "--no-package-lock", "--ignore-scripts", ...tarballs]);
}

/** Bundles the extension and its tests for a platform, and returns the extension's bundled files. */
async function bundle(platform, outdir) {
  const options = {
    absWorkingDir: fixtureDir,
    outdir,
    platform,
    bundle: true,
    format: "cjs",
    target: "es2022",
    external: ["vscode"],
  };
  const extension = await esbuild.build({ ...options, entryPoints: ["src/extension.ts"], metafile: true });
  await esbuild.build({ ...options, entryPoints: { tests: "test/index.ts" } });
  return Object.keys(extension.metafile.inputs);
}

/** Fails unless winston-vscode is the only package in the web bundle: Winston needs Node modules. */
function requireNoWinston(webInputs) {
  const packageFiles = webInputs.filter((file) => file.includes("node_modules/"));
  const isOwnFile = (file) => file.startsWith("node_modules/@awalsh128/winston-vscode/");
  const otherFiles = packageFiles.filter((file) => !isOwnFile(file));
  if (packageFiles.length === 0 || otherFiles.length > 0) {
    throw new Error(`Expected only winston-vscode in the web bundle, got: ${packageFiles.join(", ")}`);
  }
}

async function testDesktop() {
  // Outside the repo, because VS Code's socket path in it has a length limit.
  const profileDir = mkdtempSync(path.join(tmpdir(), "winston-vscode-"));
  try {
    await runDesktopTests({
      version: "stable",
      extensionDevelopmentPath: fixtureDir,
      extensionTestsPath: path.join(distDir, "desktop/tests.js"),
      launchArgs: [
        workspaceDir,
        "--disable-workspace-trust",
        "--disable-extensions",
        `--user-data-dir=${path.join(profileDir, "user-data")}`,
        `--extensions-dir=${path.join(profileDir, "extensions")}`,
      ],
    });
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
}

/** Finds a port nothing listens on, since test-web's default of 3000 is often taken by a dev server. */
async function findFreePort() {
  const server = createServer().listen(0, "localhost");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function testWeb() {
  run("npx", ["playwright", "install", "--only-shell", "chromium"]);
  await runWebTests({
    browserType: "chromium",
    quality: "stable",
    port: await findFreePort(),
    extensionDevelopmentPath: fixtureDir,
    extensionTestsPath: path.join(distDir, "web/tests.js"),
    folderPath: workspaceDir,
  });
}

prepareDist();
installPackedPackages();
run("npx", ["tsc", "--project", "tsconfig.json"]);
run("npx", ["tsc", "--project", "tsconfig.web.json"]);
await bundle("node", "dist/desktop");
requireNoWinston(await bundle("browser", "dist/web"));
await testDesktop();
await testWeb();
