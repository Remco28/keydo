import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dir, "..");
const html = await readFile(join(projectRoot, "index.html"), "utf8");
if (!html.includes('<link rel="stylesheet" href="/assets/styles.css">')) {
  throw new Error("index.html does not link /assets/styles.css");
}
if (!html.includes('<script type="module" src="/src/app.js"></script>')) {
  throw new Error("index.html does not load /src/app.js");
}

const taskModules = resolve(projectRoot, "src");
const rawScript = await readFile(join(taskModules, "app.js"), "utf8");
const script = rawScript.replace(/(["'])\/src\/([^"']+)\1/g, (_match, quote, modulePath) => {
  const target = modulePath === "fractional-indexing.js"
    ? resolve(projectRoot, "node_modules/fractional-indexing/src/index.js")
    : resolve(taskModules, modulePath);
  return `${quote}${target}${quote}`;
});

try {
  new Bun.Transpiler({ loader: "js" }).transformSync(script);
} catch (error) {
  console.error("src/app.js has invalid JavaScript syntax:");
  console.error(error);
  process.exit(1);
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), "keydo-app-check-"));
const sourcePath = join(temporaryDirectory, "app-module.js");
try {
  await writeFile(sourcePath, script);
  const compiler = Bun.spawn([
    "bunx", "tsc", "--ignoreConfig", "--noEmit", "--allowJs", "--checkJs", "--noImplicitAny", "false",
    "--strictNullChecks", "false", "--skipLibCheck", "--target", "ES2022", "--module", "ESNext",
    "--moduleResolution", "bundler", "--lib", "DOM,DOM.Iterable,ES2022", sourcePath
  ], { cwd: projectRoot, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(compiler.stdout).text(),
    new Response(compiler.stderr).text(),
    compiler.exited
  ]);
  const output = `${stdout}\n${stderr}`;
  const unresolvedNames = output.match(/error TS(?:2304|2552|2503|2307):[^\r\n]*/g) ?? [];
  const compilerProducedDiagnostics = /app-module\.js\(\d+,\d+\): error TS\d+:/.test(output);
  if (unresolvedNames.length) {
    unresolvedNames.forEach(diagnostic => console.error(diagnostic));
    process.exitCode = 1;
  } else if (exitCode === 0 || compilerProducedDiagnostics) {
    console.log("No unresolved identifiers in src/app.js");
  } else {
    console.error(output.trim() || "App module checker failed without diagnostics");
    process.exitCode = exitCode || 1;
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
