import { mkdir } from "node:fs/promises";
import { type ServerType, serve } from "@hono/node-server";
import type { Hono } from "hono";
import { createApp } from "./app.js";
import { ArchiveService } from "./archive/archiveService.js";
import { ArchiveStore, repoForArchiveFile } from "./archive/archiveStore.js";
import { type BuildLauncher, createBuildLauncher } from "./build/launcher.js";
import { CodeService } from "./code/codeService.js";
import { createZedOpener, type OpenInEditor } from "./code/editor.js";
import { WorktreeIndex } from "./code/worktrees.js";
import { prLinkHostFor, type TimthinkConfig } from "./config.js";
import { DocsStore } from "./docs/store.js";
import type { DocsIndex, GithubRepo } from "./docs/types.js";
import { type DocsWatcher, watchDocsRoot } from "./docs/watcher.js";
import { EventHub } from "./events.js";
import { groupForRepo, groupNames } from "./groups/repoGroups.js";
import { HistoryService } from "./history/historyService.js";
import { InboxService } from "./inbox/inboxService.js";
import { DocMoveService } from "./migration/docMoveService.js";
import { MovedDocs } from "./migration/movedDocs.js";
import { ChecklistStore } from "./pages/checklistStore.js";
import { AuthoredPages } from "./pages/pageBundle.js";
import { PreferencesStore } from "./preferences/preferencesStore.js";
import { isManifestPath } from "./projects/manifest.js";
import { ProjectService } from "./projects/projectService.js";
import { affectsProjects, ProjectRegistry } from "./projects/registry.js";
import { type CompletionDeps, completePlansWithMergedPrs, markPlanDone } from "./prs/completion.js";
import { createGhRunner, findGh, type GraphqlRunner } from "./prs/ghClient.js";
import { PrService } from "./prs/prService.js";
import { Publisher } from "./publish/publisher.js";
import { readVercelToken, VercelClient } from "./publish/vercel.js";
import { ReadOnlyError } from "./readOnly.js";
import { createFinderRevealer, type RevealInFinder } from "./reveal.js";
import { docHash, docPathForReviewFile } from "./reviews/paths.js";
import { type HubDocWrite, ReviewService } from "./reviews/reviewService.js";
import { RoundStore, roundIdOf } from "./rounds/roundStore.js";
import { allowedOrigins, createSessionToken } from "./security.js";
import { SeenStore } from "./seen/seenStore.js";
import { DOC_SESSIONS_LOG, SESSIONS_LOG } from "./sessions/hookLog.js";
import { createPsRunner, type LiveClaudeProcess, scanLiveClaudeProcesses } from "./sessions/liveProcesses.js";
import { type SessionChange, SessionStore } from "./sessions/sessionStore.js";
import { createMacOpener, type OpenUrl } from "./sessions/warp.js";
import { defaultWebDist, mountWebApp } from "./webAssets.js";

const PUBLISH_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export const BIND_HOST = "127.0.0.1";

export interface StartOptions {
  config: TimthinkConfig;
  webDist?: string | null;
  extraOrigins?: readonly string[];
  openInEditor?: OpenInEditor;
  openUrl?: OpenUrl;
  revealInFinder?: RevealInFinder;
  watch?: boolean;
  scanLiveProcesses?: () => Promise<LiveClaudeProcess[] | null>;
  graphqlRunner?: GraphqlRunner;
  launchBuild?: BuildLauncher;
  log?: (message: string) => void;
}

export interface RunningServer {
  url: string;
  token: string;
  close(): Promise<void>;
}

class GithubByRepo {
  private readonly known = new Map<string, GithubRepo | null>();

  constructor(private readonly code: CodeService) {}

  get(repo: string): GithubRepo | null {
    return this.known.get(repo) ?? null;
  }

  async refresh(repos: Iterable<string>): Promise<void> {
    const missing = [...repos].filter((repo) => !this.known.has(repo));
    const resolved = await Promise.all(
      missing.map(async (repo) => [repo, await this.code.githubForRepo(repo)] as const),
    );
    for (const [repo, github] of resolved) this.known.set(repo, github);
  }
}

export interface Runtime {
  app: Hono;
  store: DocsStore;
  sessions: SessionStore;
  reviews: ReviewService;
  history: HistoryService;
  seen: SeenStore;
  inbox: InboxService;
  archive: ArchiveService;
  prs: PrService;
  projects: ProjectRegistry;
  rounds: RoundStore;
  hub: EventHub;
  token: string;
  publisher: Publisher;
  startHistory(): Promise<void>;
  startWatching(): DocsWatcher;
  startSessionTracking(): DocsWatcher;
  startRoundTracking(): Promise<DocsWatcher>;
  startPrTracking(): () => void;
}

const BACKFILL_INTERVAL_MS = 5 * 60_000;
const LIVENESS_INTERVAL_MS = 10_000;
const INDEX_MAX_AGE_MS = 60 * 60_000;
const HOOK_LOGS = new Set([SESSIONS_LOG, DOC_SESSIONS_LOG]);

function startSessionTracking(sessions: SessionStore, log: (message: string) => void): DocsWatcher {
  const liveness = setInterval(() => void sessions.refreshLiveness(), LIVENESS_INTERVAL_MS);
  liveness.unref();
  void sessions.refreshLiveness();
  const backfill = (): void => {
    sessions
      .runBackfill()
      .then((stats) => {
        if (stats.scanned > 0) {
          log(`backfilled ${stats.scanned}/${stats.files} transcript(s) in ${Math.round(stats.durationMs)}ms`);
        }
      })
      .catch((error: unknown) => log(`transcript backfill failed: ${String(error)}`));
  };
  backfill();
  const interval = setInterval(backfill, BACKFILL_INTERVAL_MS);
  interval.unref();
  const watcher = watchDocsRoot(
    sessions.stateDir,
    (relPaths) => {
      if (!relPaths.some((relPath) => HOOK_LOGS.has(relPath))) return;
      sessions
        .readHookLogs()
        .then((change) => sessions.refreshTranscripts(change.sessionIds))
        .catch((error: unknown) => log(`reading hook logs failed: ${String(error)}`));
    },
    { onError: (error) => log(`state watcher error: ${error.message}`) },
  );
  return {
    close(): void {
      clearInterval(interval);
      clearInterval(liveness);
      watcher.close();
    },
  };
}

export async function createRuntime(options: StartOptions): Promise<Runtime> {
  const { config } = options;
  const log = options.log ?? (() => {});
  const projects = new ProjectRegistry(config.docsRoot);
  const store = new DocsStore(config.docsRoot, projects);
  const hub = new EventHub();
  const code = new CodeService(config);
  const github = new GithubByRepo(code);
  const token = createSessionToken();
  const seen = new SeenStore({ stateDir: config.stateDir, log });
  const preferences = new PreferencesStore(config.stateDir);
  await preferences.load();
  const movedDocs = new MovedDocs(config.stateDir);
  await movedDocs.load();
  const sessions = new SessionStore({
    docsRoot: config.docsRoot,
    stateDir: config.stateDir,
    claudeProjectsDir: config.claudeProjectsDir,
    scanLiveProcesses:
      options.scanLiveProcesses ?? (() => scanLiveClaudeProcesses(config.claudeSessionsDir, createPsRunner())),
    onChange: (change: SessionChange) => {
      prs.invalidateSessions();
      hub.publish({ type: "sessions-changed", ...change, version: hub.nextVersion() });
    },
    resolveMovedDoc: (docPath) => movedDocs.resolve(docPath),
  });
  const history = new HistoryService({
    docsRoot: config.docsRoot,
    store,
    sessions,
    keepHashes: (docPath) => seen.keepHashes(docPath),
    readOnly: config.readOnly,
    onSnapshot: (docPath) => hub.publish({ type: "history-changed", path: docPath, version: hub.nextVersion() }),
    log,
  });
  const onHubDocWrite = ({ docPath, before, after, actorName }: HubDocWrite): void => {
    history.recordHubWrite(docPath, after, actorName);
    if (seen.get(docPath)?.hash !== docHash(before)) return;
    seen
      .markSeen(docPath, docHash(after))
      .then(() => hub.publish({ type: "seen-changed", path: docPath, version: hub.nextVersion() }))
      .catch((error: unknown) => log(`marking a hub write seen failed: ${String(error)}`));
  };
  const reviews = new ReviewService({
    docsRoot: config.docsRoot,
    userName: config.userName,
    readOnly: config.readOnly,
    onDocWrite: onHubDocWrite,
  });
  const archive = new ArchiveService({
    docs: store,
    archives: new ArchiveStore(config.docsRoot, { readOnly: config.readOnly }),
    projectStatusOf: (doc) => (doc.projectId ? (projects.project(doc.projectId)?.manifest.status ?? null) : null),
    log,
  });
  let lastPrAttention = "";
  const prs: PrService = new PrService({
    settings: config.prs,
    stateDir: config.stateDir,
    docs: store,
    sessions,
    githubFor: (repo) => github.get(repo),
    isArchived: (summary) => archive.isArchived(summary),
    detachedFor: (doc) => {
      const detached = doc.projectId ? (projects.project(doc.projectId)?.manifest.detached ?? []) : [];
      return detached.filter((ref) => ref.repo === doc.codeRepo).map((ref) => ref.number);
    },
    runner: options.graphqlRunner ?? createGhRunner(() => findGh(config.prs.ghPath)),
    onChange: (paths) => {
      hub.publish({ type: "prs-changed", paths, version: hub.nextVersion() });
      const attention = JSON.stringify(store.allDocs().map((doc) => prs.attentionFor(doc)));
      if (attention === lastPrAttention) return;
      lastPrAttention = attention;
      cachedIndex = null;
      hub.publish({ type: "index-changed", version: hub.nextVersion() });
    },
    hasViewers: () => hub.viewerCount > 0,
    onPrsSettled: (paths) => {
      completeMergedPlans(paths).catch((error: unknown) => log(`completing merged plans failed: ${String(error)}`));
    },
    log,
  });
  const completionDeps: CompletionDeps = {
    docsRoot: config.docsRoot,
    readOnly: config.readOnly,
    docs: store,
    prs,
    onDocWrite: onHubDocWrite,
    log,
  };
  const completeMergedPlans = (paths: readonly string[]): Promise<void> =>
    completePlansWithMergedPrs(paths, completionDeps);
  const resolveCompletion = async (docPath: string, done: boolean): Promise<boolean> => {
    const awaiting = prs.awaitingCompletion(docPath);
    if (!awaiting) return false;
    if (done) {
      if (config.readOnly) throw new ReadOnlyError();
      await markPlanDone(docPath, completionDeps);
    }
    await prs.markCompleted(docPath, awaiting.marker, { announce: false });
    return true;
  };
  const rounds = new RoundStore(config.stateDir);
  const inbox = new InboxService({
    store,
    reviews: reviews.store,
    rounds,
    isArchived: (summary) => archive.isArchived(summary),
  });

  await projects.scan();
  await Promise.all([store.scanAll(), sessions.init()]);
  const seenInit = await seen.init(
    store.allDocs().flatMap((doc) => {
      const hash = store.contentOf(doc.path)?.hash;
      return hash ? [{ path: doc.path, hash }] : [];
    }),
  );
  if (seenInit.created) log(`initialised seen.json with ${store.allDocs().length} doc(s)`);
  await Promise.all([archive.init(), prs.init()]);
  await prs.moveDocs(movedDocs.all());
  let cachedIndex: DocsIndex | null = null;
  let cachedAt = 0;
  const repoNames = (): string[] => store.codeRepoNames();
  await github.refresh(repoNames());

  const getIndex = (): DocsIndex => {
    if (!cachedIndex || Date.now() - cachedAt > INDEX_MAX_AGE_MS) {
      cachedIndex = store.buildIndex({
        repoInfo: (repo) => {
          const remote = github.get(repo);
          return {
            github: remote,
            prLinks: prLinkHostFor(config, repo),
            group: groupForRepo(config.groups, repo, remote),
            hidden: preferences.isRepoHidden(repo),
            buildLauncher: Boolean(config.repos[repo]?.buildLaunch),
          };
        },
        codeRepoInfo: (repo) => ({
          github: github.get(repo),
          prLinks: prLinkHostFor(config, repo),
          buildLauncher: Boolean(config.repos[repo]?.buildLaunch),
        }),
        archiveOf: (summary) => archive.stateFor(summary),
        prAttentionOf: (summary) => prs.attentionFor(summary),
        groupOrder: (assigned) => (config.groups ? groupNames(config.groups, assigned) : null),
        sidebarQuotes: config.sidebarQuotes,
      });
      cachedAt = Date.now();
    }
    return cachedIndex;
  };

  const publishPreferencesChange = (): void => {
    cachedIndex = null;
    hub.publish({ type: "index-changed", version: hub.nextVersion() });
  };

  const publishArchiveChange = (paths: string[]): void => {
    cachedIndex = null;
    hub.publish({ type: "archive-changed", paths, version: hub.nextVersion() });
  };

  const reloadArchives = async (relPaths: readonly string[]): Promise<void> => {
    const repos = [...new Set(relPaths.map(repoForArchiveFile).filter((repo) => repo !== null))];
    const changed = await Promise.all(repos.map((repo) => archive.reloadRepo(repo)));
    if (changed.some(Boolean)) publishArchiveChange([]);
  };

  const publishReviewChanges = (relPaths: readonly string[]): void => {
    const docPaths = new Set(relPaths.map(docPathForReviewFile).filter((docPath) => docPath !== null));
    for (const docPath of docPaths) hub.publish({ type: "review-changed", path: docPath, version: hub.nextVersion() });
  };

  const handleChanges = async (relPaths: string[]): Promise<void> => {
    publishReviewChanges(relPaths);
    await reloadArchives(relPaths);
    const manifestWritten = relPaths.some(isManifestPath);
    const projectsChanged = affectsProjects(relPaths) && ((await projects.scan()) || manifestWritten);
    if (projectsChanged) store.redecorate();
    const result = await store.applyChanges(relPaths);
    if (!result.changed && !projectsChanged) return;
    await Promise.all([github.refresh(repoNames()), archive.ensureRepos(store.repoNames())]);
    cachedIndex = null;
    history.schedule(result.changedDocs);
    for (const docPath of result.changedDocs) {
      hub.publish({ type: "doc-changed", path: docPath, version: hub.nextVersion() });
    }
    for (const docPath of result.removedDocs) {
      hub.publish({ type: "doc-removed", path: docPath, version: hub.nextVersion() });
    }
    hub.publish({ type: "index-changed", version: hub.nextVersion() });
    log(`re-indexed ${relPaths.length} path(s)`);
  };

  const docMoves = new DocMoveService({
    docsRoot: config.docsRoot,
    stateDir: config.stateDir,
    registry: projects,
    seen,
    movedDocs,
    readOnly: config.readOnly,
    onMoved: async (moves) => {
      await prs.moveDocs(moves);
      await projects.scan();
      store.redecorate();
      await store.scanAll();
      await Promise.all([github.refresh(repoNames()), archive.ensureRepos(store.repoNames())]);
      await Promise.all(store.repoNames().map((repo) => archive.reloadRepo(repo)));
      await sessions.reloadHookLogs();
      cachedIndex = null;
      hub.publish({ type: "index-changed", version: hub.nextVersion() });
    },
  });

  const vercelToken = await readVercelToken();
  const publisher = new Publisher({
    docsRoot: config.docsRoot,
    stateDir: config.stateDir,
    webDist: options.webDist ?? defaultWebDist(),
    vercel: vercelToken ? new VercelClient({ token: vercelToken, fetch }) : null,
    now: () => new Date(),
  });

  const app: Hono = createApp({
    config,
    publisher,
    store,
    hub,
    code,
    openInEditor: options.openInEditor ?? createZedOpener(),
    sessions,
    reviews,
    history,
    seen,
    inbox,
    archive,
    prs,
    projects,
    rounds,
    docMoves,
    movedDocs,
    projectService: new ProjectService({ docsRoot: config.docsRoot, registry: projects, readOnly: config.readOnly }),
    pages: new AuthoredPages(config.docsRoot),
    checklists: new ChecklistStore(config.docsRoot, config.readOnly),
    githubFor: (repo) => github.get(repo),
    worktrees: new WorktreeIndex(config),
    resolveCompletion,
    launchBuild: options.launchBuild ?? createBuildLauncher(),
    onArchiveChange: (docPath) => publishArchiveChange([docPath]),
    preferences,
    onPreferencesChange: publishPreferencesChange,
    openUrl: options.openUrl ?? createMacOpener(),
    revealInFinder: options.revealInFinder ?? createFinderRevealer(),
    getIndex,
    token,
    origins: allowedOrigins(config.port, options.extraOrigins),
  });

  const webDist = options.webDist === undefined ? defaultWebDist() : options.webDist;
  if (webDist) mountWebApp(app, webDist, token);

  return {
    app,
    store,
    sessions,
    reviews,
    history,
    seen,
    inbox,
    archive,
    prs,
    projects,
    rounds,
    hub,
    token,
    publisher,
    startPrTracking: () => prs.start(),
    startHistory: async () => {
      const stats = await history.snapshotAll();
      if (stats.saved > 0) {
        log(`snapshotted ${stats.saved}/${stats.docs} doc(s) in ${Math.round(stats.durationMs)}ms`);
      }
    },
    startSessionTracking: () => startSessionTracking(sessions, log),
    startRoundTracking: async () => {
      await mkdir(rounds.dir, { recursive: true });
      return watchDocsRoot(
        rounds.dir,
        (relPaths) => {
          const ids = [...new Set(relPaths.map(roundIdOf).filter((id) => id !== null))];
          if (ids.length > 0) hub.publish({ type: "rounds-changed", ids, version: hub.nextVersion() });
        },
        { onError: (error) => log(`rounds watcher error: ${error.message}`) },
      );
    },
    startWatching: () =>
      watchDocsRoot(
        config.docsRoot,
        (relPaths) => {
          handleChanges(relPaths).catch((error: unknown) => log(`re-index failed: ${String(error)}`));
        },
        { onError: (error) => log(`watcher error: ${error.message}`) },
      ),
  };
}

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const runtime = await createRuntime(options);
  const watcher = options.watch === false ? null : runtime.startWatching();
  const sessionTracking = options.watch === false ? null : runtime.startSessionTracking();
  const roundTracking = options.watch === false ? null : await runtime.startRoundTracking();
  const stopPrTracking = options.watch === false ? null : runtime.startPrTracking();
  const removeExpiredPublishes = () =>
    void runtime.publisher
      .removeExpired()
      .catch((error: unknown) => options.log?.(`removing expired publishes failed: ${String(error)}`));
  const publishCleanup =
    options.watch === false ? null : setInterval(removeExpiredPublishes, PUBLISH_CLEANUP_INTERVAL_MS);
  if (publishCleanup) {
    removeExpiredPublishes();
  }
  if (options.watch !== false) {
    runtime.startHistory().catch((error: unknown) => options.log?.(`snapshotting docs failed: ${String(error)}`));
  }
  const server = await new Promise<ServerType>((resolve, reject) => {
    const instance = serve({ fetch: runtime.app.fetch, hostname: BIND_HOST, port: options.config.port }, () =>
      resolve(instance),
    );
    instance.once("error", reject);
  });
  return {
    url: `http://${BIND_HOST}:${options.config.port}`,
    token: runtime.token,
    close: () =>
      new Promise<void>((resolve) => {
        watcher?.close();
        sessionTracking?.close();
        roundTracking?.close();
        stopPrTracking?.();
        if (publishCleanup) {
          clearInterval(publishCleanup);
        }
        runtime.history.close();
        server.close(() => resolve());
        if ("closeAllConnections" in server) server.closeAllConnections();
      }),
  };
}
