export function capText(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return text;
  const marker = "\n...[truncated]...\n";
  if (maxChars <= marker.length + 20) return text.slice(0, maxChars);
  const available = maxChars - marker.length;
  const head = Math.ceil(available * 0.6);
  const tail = available - head;
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`;
}
