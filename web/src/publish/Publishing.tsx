import { useQueryClient } from "@tanstack/react-query";
import type { PublishRecord, PublishSubject } from "@timthink/server";
import { VERCEL_TOKEN_SETUP_COMMAND } from "@timthink/server/shared";
import { Copy, Globe, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { publish, unpublish } from "../api/projects";
import { queryKeys, usePublishes } from "../api/queries";
import { Button } from "../components/Button";
import { CopyCommandButton } from "../components/CopyCommandButton";
import { Dialog } from "../components/Dialog";
import { SectionHeading } from "../components/PageHeader";
import { useToast } from "../lib/toast";

const TTL_CHOICES = [
  { hours: 24, label: "1 day" },
  { hours: 7 * 24, label: "7 days" },
  { hours: 30 * 24, label: "30 days" },
] as const;
const DEFAULT_TTL_HOURS = 7 * 24;

const SUBJECT_COPY: Record<PublishSubject["kind"], { heading: string; warning: string }> = {
  project: {
    heading: "Publish this project",
    warning:
      "Anyone with the link can read this page until it expires: the project page, its PRs and every doc in the project, in full.",
  },
  doc: {
    heading: "Publish this plan",
    warning:
      "Anyone with the link can read this plan in full until it expires, with the images and files it links to. Comments and answers stay in the hub.",
  },
};

export function PublishButton({ subject }: { subject: PublishSubject }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" icon={<Globe className="size-3.5" aria-hidden />} onClick={() => setOpen(true)}>
        Publish
      </Button>
      {open ? <PublishDialog subject={subject} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function PublishedPages({ subject }: { subject: PublishSubject }) {
  const { data } = usePublishes(subject);
  const publishes = data?.publishes ?? [];
  if (publishes.length === 0) {
    return null;
  }
  return (
    <section className="mb-10">
      <SectionHeading>Published</SectionHeading>
      <PublishedList subject={subject} publishes={publishes} />
    </section>
  );
}

export function PublishDialog({ subject, onClose }: { subject: PublishSubject; onClose: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data } = usePublishes(subject);
  const [ttlHours, setTtlHours] = useState<number>(DEFAULT_TTL_HOURS);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<PublishRecord | null>(null);
  const copy = SUBJECT_COPY[subject.kind];
  const livePublishes = data?.publishes ?? [];
  const publishSubject = async () => {
    setPublishing(true);
    try {
      const record = await publish(subject, ttlHours);
      setPublished(record);
      await queryClient.invalidateQueries({ queryKey: queryKeys.publishes(subject) });
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't publish", "bad");
    } finally {
      setPublishing(false);
    }
  };
  return (
    <Dialog title={copy.heading} onClose={onClose} busy={publishing}>
      {published ? (
        <>
          <p className="m-0 text-ui text-ink-64">
            Published until {formatExpiry(published.expiresAt)}. Vercel takes a minute to bring it up.
          </p>
          <div className="flex items-center gap-2 rounded-button border border-line bg-surface px-3 py-2">
            <a
              href={published.url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 truncate font-mono text-meta text-ink hover:underline"
            >
              {published.url}
            </a>
            <CopyLinkButton url={published.url} />
          </div>
        </>
      ) : (
        <>
          {subject.kind === "doc" && livePublishes.length > 0 ? (
            <PublishedList subject={subject} publishes={livePublishes} />
          ) : null}
          <p className="m-0 rounded-button border border-line bg-bad-soft px-3 py-2 text-ui text-ink">{copy.warning}</p>
          {data && !data.canPublish ? (
            <div className="flex flex-col gap-2 text-ui text-ink-64">
              <p className="m-0">
                The hub has no Vercel token. Save yours to the Keychain once with this command, which asks for it
                without showing it, then restart the hub:
              </p>
              <div className="flex items-center gap-2 rounded-button border border-line bg-surface py-1 pr-1 pl-3">
                <code className="min-w-0 flex-1 truncate font-mono text-meta text-ink">
                  {VERCEL_TOKEN_SETUP_COMMAND}
                </code>
                <CopyCommandButton command={VERCEL_TOKEN_SETUP_COMMAND} label="Copy the Keychain command" />
              </div>
            </div>
          ) : null}
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-32">
              Readable for
            </legend>
            <div className="flex gap-2">
              {TTL_CHOICES.map((choice) => (
                <label
                  key={choice.hours}
                  className={`flex cursor-pointer items-center gap-2 rounded-button border px-3 py-1.5 text-ui ${
                    ttlHours === choice.hours ? "border-ink-32 bg-surface text-ink" : "border-line text-ink-64"
                  }`}
                >
                  <input
                    type="radio"
                    name="publish-ttl"
                    className="sr-only"
                    checked={ttlHours === choice.hours}
                    onChange={() => setTtlHours(choice.hours)}
                  />
                  {choice.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button tone="ghost" onClick={onClose} disabled={publishing}>
              Cancel
            </Button>
            <Button
              tone="primary"
              disabled={publishing || !data?.canPublish}
              icon={publishing ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null}
              onClick={() => void publishSubject()}
            >
              {publishing ? "Publishing…" : "Publish"}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function PublishedList({ subject, publishes }: { subject: PublishSubject; publishes: readonly PublishRecord[] }) {
  return (
    <ul className="m-0 list-none overflow-hidden rounded-card border border-line bg-surface p-0">
      {publishes.map((record) => (
        <PublishedRow key={record.deploymentId} subject={subject} record={record} />
      ))}
    </ul>
  );
}

function PublishedRow({ subject, record }: { subject: PublishSubject; record: PublishRecord }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const unpublishRecord = async () => {
    setBusy(true);
    try {
      await unpublish(record.deploymentId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.publishes(subject) });
      toast("Unpublished. The link no longer works.");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't unpublish", "bad");
      setBusy(false);
    }
  };
  return (
    <li className="flex items-center gap-3 border-b border-line-soft px-4 py-3 last:border-b-0">
      <Globe className="size-4 flex-none text-ink-32" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 flex-1">
        <a
          href={record.url}
          target="_blank"
          rel="noreferrer"
          className="block truncate font-mono text-meta text-ink hover:underline"
        >
          {record.url}
        </a>
        <span className="block text-meta text-ink-64">Readable until {formatExpiry(record.expiresAt)}</span>
      </span>
      <CopyLinkButton url={record.url} />
      <Button size="sm" tone="ghost" disabled={busy} onClick={() => void unpublishRecord()}>
        Unpublish
      </Button>
    </li>
  );
}

function CopyLinkButton({ url }: { url: string }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Copied the link");
    } catch {
      toast("Couldn't copy to the clipboard", "bad");
    }
  };
  return (
    <Button size="sm" tone="ghost" icon={<Copy className="size-3.5" aria-hidden />} onClick={() => void copy()}>
      Copy link
    </Button>
  );
}

function formatExpiry(expiresAt: string) {
  return new Date(expiresAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}
