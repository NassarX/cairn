export function parseFileUri(uri: string): string | null {
  if (!uri.startsWith("file:./")) return null;
  const path = uri.slice("file:./".length);
  if (path === "" || path.includes("\\") || path.includes("\0")) return null;
  return path.split("/").some((seg) => seg === "" || seg === "..") ? null : path;
}
