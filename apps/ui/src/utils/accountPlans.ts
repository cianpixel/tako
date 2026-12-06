/** Compact display names; preserve the original label for tooltips and metadata. */
export function shortPlanLabel(label: string): string {
  const name = label.trim();
  const personal = /^Personal\s*\(([^)]+)\)$/i.exec(name);
  if (personal) return personal[1].trim();

  const google = /^Google AI (Plus|Pro|Ultra)$/i.exec(name);
  if (google) return google[1];

  if (/^Antigravity Starter Quota$/i.test(name)) return 'Starter';
  return name;
}
