const units = ["bytes", "KB", "MB", "GB", "TB"];

/** `1.5 MB`, or "unknown". */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return "unknown";
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0
    ? `${String(value)} bytes`
    : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit] ?? ""}`;
}
