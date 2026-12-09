import { access, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import type { CodeRepoInfo } from "../docs/types.js";
import { scanFences } from "../markdown/fences.js";
import { demoSources, linkTargets, relativeTarget } from "../markdown/relativeLinks.js";
import type { ChecklistResults } from "../pages/checklistStore.js";
import { PROJECT_PAGE_FILE } from "../pages/pageFile.js";
import type { ProjectDetail } from "../projects/projectView.js";
import { resolveInsideRoot } from "../safePath.js";
import {
  type DocExport,
  EXPORT_DATA_ELEMENT_ID,
  type ExportDoc,
  type ProjectExport,
  toExportDoc,
} from "./exportData.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEB_SRC = path.join(REPO_ROOT, "web", "src");
const WEB_NODE_MODULES = path.join(REPO_ROOT, "web", "node_modules");
const SERVER_SHARED = path.join(REPO_ROOT, "server", "src", "shared.ts");
const MAX_EXPORTED_FILE_BYTES = 10 * 1024 * 1024;
const CSS_ASSET_URL = /url\(\/assets\/([^)"']+)\)/g;

export interface ExportFile {
  path: string;
  data: Buffer;
}

export interface PublishWindow {
  publishedAt: Date;
  expiresAt: Date;
}

interface SiteInput extends PublishWindow {
  docsRoot: string;
  webDist: string;
}

export interface ProjectExportInput extends SiteInput {
  detail: ProjectDetail;
  checklists: Record<string, ChecklistResults>;
}

export interface DocExportInput extends SiteInput {
  doc: ExportDoc;
  repoLink: CodeRepoInfo | null;
}

export class ExportError extends Error {}

export async function buildProjectExport(input: ProjectExportInput): Promise<ExportFile[]> {
  const { docsRoot, detail } = input;
  const pagePath = `${detail.project.id}/${PROJECT_PAGE_FILE}`;
  const pageFile = path.join(docsRoot, pagePath);
  const data: ProjectExport = {
    kind: "project",
    detail: { ...detail, questions: [], threads: [], rounds: [], looksFinished: [], sessions: [] },
    pagePath,
    docs: await Promise.all(
      detail.project.docs.map(async (doc) => toExportDoc(doc, await readFile(path.join(docsRoot, doc.path), "utf8"))),
    ),
    checklists: input.checklists,
    publishedAt: input.publishedAt.toISOString(),
    expiresAt: input.expiresAt.toISOString(),
  };
  const attachmentPaths = detail.attachments
    .filter((attachment) => attachment.size <= MAX_EXPORTED_FILE_BYTES)
    .map((attachment) => attachment.path);
  return siteFiles({
    ...input,
    data,
    title: detail.project.title,
    pageFile: (await fileExists(pageFile)) ? pageFile : null,
    files: await exportedFiles(docsRoot, attachmentPaths),
  });
}

export async function buildDocExport(input: DocExportInput): Promise<ExportFile[]> {
  const { docsRoot, doc } = input;
  const data: DocExport = {
    kind: "doc",
    doc,
    repoLink: input.repoLink,
    publishedAt: input.publishedAt.toISOString(),
    expiresAt: input.expiresAt.toISOString(),
  };
  const linked = await linkedFilePaths(docsRoot, doc);
  return siteFiles({ ...input, data, title: doc.title, pageFile: null, files: await exportedFiles(docsRoot, linked) });
}

async function siteFiles(
  input: SiteInput & { data: ProjectExport | DocExport; title: string; pageFile: string | null; files: ExportFile[] },
): Promise<ExportFile[]> {
  const scripts = await bundleExport(input.docsRoot, input.pageFile);
  const css = await hubStylesheet(input.webDist);
  return [
    { path: "index.html", data: Buffer.from(indexHtml({ data: input.data, title: input.title, cssName: css.name })) },
    ...scripts,
    { path: "middleware.js", data: Buffer.from(expiryMiddleware(input.expiresAt)) },
    ...css.files,
    ...input.files,
  ];
}

async function linkedFilePaths(docsRoot: string, doc: ExportDoc) {
  const docDir = path.posix.dirname(doc.path);
  const fences = scanFences(doc.raw);
  const linked = [...linkTargets(doc.raw, fences), ...demoSources(doc.raw, fences)].flatMap(({ target }) => {
    const relative = relativeTarget(target);
    return relative === null ? [] : [path.posix.normalize(path.posix.join(docDir, relative))];
  });
  const candidates = [...new Set(linked)].filter((filePath) => !filePath.toLowerCase().endsWith(".md"));
  const sized = await Promise.all(
    candidates.map(async (filePath) => ({ filePath, size: await exportableSize(docsRoot, filePath) })),
  );
  return sized.filter(({ size }) => size !== null && size <= MAX_EXPORTED_FILE_BYTES).map(({ filePath }) => filePath);
}

async function exportableSize(docsRoot: string, filePath: string) {
  const absolute = await resolveInsideRoot(docsRoot, filePath).catch(() => null);
  const info = absolute ? await stat(absolute).catch(() => null) : null;
  return info?.isFile() ? info.size : null;
}

function exportedFiles(docsRoot: string, filePaths: readonly string[]) {
  return Promise.all(
    filePaths.map(async (filePath) => ({
      path: `files/${filePath}`,
      data: await readFile(path.join(docsRoot, filePath)),
    })),
  );
}

export function expiryMiddleware(expiresAt: Date) {
  return [
    `const EXPIRES_AT = ${expiresAt.getTime()};`,
    "export default function middleware() {",
    "  if (Date.now() >= EXPIRES_AT) {",
    '    return new Response("This page has expired.", { status: 410, headers: { "content-type": "text/plain" } });',
    "  }",
    '  return new Response(null, { headers: { "x-middleware-next": "1" } });',
    "}",
    "",
  ].join("\n");
}

function indexHtml({ data, title, cssName }: { data: ProjectExport | DocExport; title: string; cssName: string }) {
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>${escapeHtml(title)}</title>`,
    `<link rel="stylesheet" href="/assets/${cssName}">`,
    "</head>",
    "<body>",
    '<div id="root"></div>',
    `<script type="application/json" id="${EXPORT_DATA_ELEMENT_ID}">${json}</script>`,
    '<script type="module" src="/app.js"></script>',
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

const EXPORT_ENTRY = "timthink-export-entry";
const SCRIPT_OUT_DIR = "timthink-export-out";

async function bundleExport(docsRoot: string, pageFile: string | null): Promise<ExportFile[]> {
  const contents = [
    `import { renderExport } from ${JSON.stringify(path.join(WEB_SRC, "export", "main.tsx"))};`,
    pageFile ? `import Page from ${JSON.stringify(pageFile)};` : "const Page = null;",
    "renderExport(Page);",
  ].join("\n");
  const outdir = path.join(docsRoot, SCRIPT_OUT_DIR);
  const result = await build({
    entryPoints: { app: EXPORT_ENTRY },
    absWorkingDir: docsRoot,
    outdir,
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    splitting: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    nodePaths: [WEB_NODE_MODULES],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
    plugins: [exportModules({ contents, resolveDir: docsRoot })],
  }).catch((error: unknown) => {
    throw new ExportError(`The page didn't bundle for publishing: ${error instanceof Error ? error.message : error}`);
  });
  return result.outputFiles.map((file) => ({
    path: path.relative(outdir, file.path).split(path.sep).join("/"),
    data: Buffer.from(file.contents),
  }));
}

function exportModules(entry: { contents: string; resolveDir: string }): Plugin {
  return {
    name: "timthink-export",
    setup(builder) {
      builder.onResolve({ filter: new RegExp(`^${EXPORT_ENTRY}$`) }, () => ({
        path: EXPORT_ENTRY,
        namespace: "entry",
      }));
      builder.onLoad({ filter: /.*/, namespace: "entry" }, () => ({ ...entry, loader: "tsx" }));
      builder.onResolve({ filter: /^timthink\/page$/ }, () => ({ path: path.join(WEB_SRC, "page", "index.ts") }));
      builder.onResolve({ filter: /^@timthink\/server\/shared$/ }, () => ({ path: SERVER_SHARED }));
    },
  };
}

async function hubStylesheet(webDist: string) {
  const assetsDir = path.join(webDist, "assets");
  const names = await readdir(assetsDir).catch(() => []);
  const name = names.find((candidate) => candidate.endsWith(".css"));
  if (!name) {
    throw new ExportError(`No built stylesheet in ${assetsDir}. Run \`pnpm build\` first.`);
  }
  const css = await readFile(path.join(assetsDir, name), "utf8");
  const referenced = [...new Set([...css.matchAll(CSS_ASSET_URL)].flatMap((match) => match[1] ?? []))];
  const fonts = await Promise.all(
    referenced.map(async (asset) => ({
      path: `assets/${asset}`,
      data: await readFile(path.join(assetsDir, asset)),
    })),
  );
  return { name, files: [{ path: `assets/${name}`, data: Buffer.from(css) }, ...fonts] };
}

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function fileExists(absolute: string) {
  return access(absolute).then(
    () => true,
    () => false,
  );
}
