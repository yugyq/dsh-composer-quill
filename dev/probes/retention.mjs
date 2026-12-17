// Synthetic host probe only. Compare a single append in memory and emit no text.
// Absence of the complete literal does not imply the suggestion was unhelpful.
export function retainedAppend(before, applied, content) {
  if (typeof before !== 'string' || typeof applied !== 'string' || !applied.startsWith(before) ||
      !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return null
  const text = content[0].text
  const tail = applied.slice(before.length)
  if (!tail.trim() || before.includes(tail) || typeof text !== 'string' || !text.startsWith(before)) return null
  return text.includes(tail, before.length)
}
