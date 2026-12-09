import {
  ChecklistStore,
  type CodeRepoInfo,
  defaultWebDist,
  type ExportDoc,
  ExportError,
  type ProjectDetail,
  ProjectRegistry,
  PublishError,
  Publisher,
  projectChecklistOwner,
  type TimthinkConfig,
  VERCEL_TOKEN_SETUP_COMMAND,
  VercelClient,
  VercelError,
} from "@timthink/server";
import { resolveDocArgument } from "./review.js";
import { DocOutsideRootError } from "./url.js";

export const PUBLISH_USAGE = `Usage: timthink publish <project | doc.md> [--ttl 7d]
       timthink unpublish <url>

Publishes a project's page, PRs and docs, or a single doc, to an unlisted Vercel URL that stops
working after --ttl (1h to 90d; default 7d). Anyone with the link can read what you published until
then. Needs the hub running and a Vercel token, saved once to your Keychain with
  ${VERCEL_TOKEN_SETUP_COMMAND}
or set in VERCEL_TOKEN.`;

const DEFAULT_TTL = "7d";
const TTL_PATTERN = /^(\d+)([hd])$/;
const HOUR_MS = 60 * 60 * 1000;
const UNIT_MS = { h: HOUR_MS, d: 24 * HOUR_MS } as const;

export interface PublishIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface PublishCommand {
  config: TimthinkConfig;
  target: string | undefined;
  ttl: string | undefined;
  io: PublishIo;
  vercelToken: string | null;
  fetchDetail: (projectId: string) => Promise<ProjectDetail | null>;
  fetchDoc: (docPath: string) => Promise<{ doc: ExportDoc; repoLink: CodeRepoInfo | null } | null>;
}

export async function runPublish(command: PublishCommand) {
  const { target, ttl, io } = command;
  if (!target) {
    io.err(PUBLISH_USAGE);
    return 1;
  }
  const ttlMs = ttlToMs(ttl ?? DEFAULT_TTL);
  if (ttlMs === null) {
    io.err(`Give --ttl as hours or days, like 12h or 7d`);
    return 1;
  }
  return target.toLowerCase().endsWith(".md")
    ? publishDoc({ ...command, target, ttlMs })
    : publishProject({ ...command, target, ttlMs });
}

export async function runUnpublish({
  config,
  target,
  io,
  vercelToken,
}: Omit<PublishCommand, "ttl" | "fetchDetail" | "fetchDoc">) {
  if (!target) {
    io.err(PUBLISH_USAGE);
    return 1;
  }
  return runWithPublisher(publisherFor(config, vercelToken), io, async (publisher) => {
    const removed = await publisher.unpublish(target);
    io.out(`Unpublished ${removed.url}`);
  });
}

interface PublishTarget extends PublishCommand {
  target: string;
  ttlMs: number;
}

async function publishProject({ config, target, ttlMs, io, vercelToken, fetchDetail }: PublishTarget) {
  const registry = new ProjectRegistry(config.docsRoot);
  await registry.scan();
  const record = registry.project(target);
  if (!record) {
    io.err(`There is no project ${target}. Run \`timthink project list\` to see them.`);
    return 1;
  }
  const detail = await fetchDetail(target).catch(() => null);
  if (!detail) {
    io.err("Couldn't read the project from the hub. Start it (`timthink doctor` shows how) and try again.");
    return 1;
  }
  const checklists = await new ChecklistStore(config.docsRoot, true).readAll(projectChecklistOwner(record));
  return runWithPublisher(publisherFor(config, vercelToken), io, async (publisher) => {
    reportPublished(io, await publisher.publishProject({ detail, checklists, ttlMs }));
  });
}

async function publishDoc({ config, target, ttlMs, io, vercelToken, fetchDoc }: PublishTarget) {
  const docPath = await resolveDocArgument(config.docsRoot, target).catch((error: unknown) => {
    if (error instanceof DocOutsideRootError) {
      return null;
    }
    throw error;
  });
  if (docPath === null) {
    io.err(`${target} isn't in the docs root (${config.docsRoot}).`);
    return 1;
  }
  const found = await fetchDoc(docPath).catch(() => null);
  if (!found) {
    io.err(`Couldn't read ${docPath} from the hub. Check the path, and that the hub is running (\`timthink doctor\`).`);
    return 1;
  }
  return runWithPublisher(publisherFor(config, vercelToken), io, async (publisher) => {
    reportPublished(io, await publisher.publishDoc({ ...found, ttlMs }));
  });
}

function reportPublished(io: PublishIo, published: { url: string; expiresAt: string }) {
  io.out(published.url);
  io.out(`Anyone with the link can read it until ${published.expiresAt}. Vercel takes a minute to bring it up.`);
}

function ttlToMs(ttl: string) {
  const match = TTL_PATTERN.exec(ttl);
  const unit = match?.[2];
  return match && (unit === "h" || unit === "d") ? Number(match[1]) * UNIT_MS[unit] : null;
}

function publisherFor(config: TimthinkConfig, vercelToken: string | null) {
  return new Publisher({
    docsRoot: config.docsRoot,
    stateDir: config.stateDir,
    webDist: defaultWebDist(),
    vercel: vercelToken ? new VercelClient({ token: vercelToken, fetch }) : null,
    now: () => new Date(),
  });
}

async function runWithPublisher(publisher: Publisher, io: PublishIo, action: (publisher: Publisher) => Promise<void>) {
  try {
    await action(publisher);
    return 0;
  } catch (error) {
    if (error instanceof PublishError || error instanceof VercelError || error instanceof ExportError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }
}
