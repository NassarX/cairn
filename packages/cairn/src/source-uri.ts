import { resolve, sep } from "node:path";

export function parseFileUri(uri: string): string | null {
  if (!uri.startsWith("file:./")) return null;
  const path = uri.slice("file:./".length);
  if (path === "" || path.includes("\\") || path.includes("\0")) return null;
  return path.split("/").some((seg) => seg === "" || seg === "..") ? null : path;
}

export function fileUri(rel: string): string {
  const uri = `file:./${rel}`;
  if (parseFileUri(uri) === null) throw new Error(`not a repo-relative path: ${rel}`);
  return uri;
}

export function resolveRepoPath(repoDir: string, uri: string): string {
  const path = parseFileUri(uri);
  if (path === null) throw new Error(`invalid file URI: ${uri}`);
  const root = resolve(repoDir);
  const abs = resolve(root, path);
  if (!abs.startsWith(root + sep)) throw new Error(`file URI escapes the repository: ${uri}`);
  return abs;
}

const NAME = /^[A-Za-z0-9._-]+$/;
const NUM = /^[0-9]{1,10}$/;

export const isGithubName = (s: string | undefined): s is string =>
  s !== undefined && NAME.test(s) && s !== "." && s !== "..";

export function parseGithubUri(
  uri: string,
): { owner: string; repo: string; kind: "issues" | "pull"; n: string } | null {
  if (!uri.startsWith("github://")) return null;
  const [owner, repo, kind, n, ...more] = uri.slice("github://".length).split("/");
  if (more.length > 0 || (kind !== "issues" && kind !== "pull")) return null;
  if (!isGithubName(owner) || !isGithubName(repo) || !NUM.test(n ?? "")) return null;
  return { owner, repo, kind, n: n as string };
}
