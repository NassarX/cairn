export function maskFences(lines: string[]): string[] {
  const out: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (m) {
        fence = { ch: (m[1] as string)[0] as string, len: (m[1] as string).length };
        out.push("[code]");
      } else out.push(line);
    } else if (m && (m[1] as string)[0] === fence.ch && (m[1] as string).length >= fence.len) fence = null;
  }
  return out;
}
