// GitHub Releases prefix custom anchor names with user-content- when rendering.
export function formatReleaseNotes(version, source) {
  const text = source.trim().replace(/\r\n/g, '\n').replace(/^# [^\n]*\n/, '').trim()
  const parts = text.split(/^## (.+)$/m)
  const sections = new Map()
  for (let i = 1; i < parts.length; i += 2) sections.set(parts[i].trim(), parts[i + 1].trim())
  const en = sections.get('English')
  const zh = sections.get('简体中文')
  const prose = value => (value ?? '').replace(/^#+ .*$/gm, '').replace(/<!--[^]*?-->/g, '')
  if (parts.length !== 5 || parts[0] || /^# /m.test(text) ||
      !/[a-z]/i.test(prose(en)) || !/\p{Script=Han}/u.test(prose(zh))) {
    throw new Error('Provide one ## English and one ## 简体中文 section with release notes in each language')
  }
  const body = [
    '[English](#user-content-english) · [简体中文](#user-content-简体中文)',
    '<a name="english"></a>\n## English', en,
    '<a name="简体中文"></a>\n## 简体中文', zh,
  ].join('\n\n') + '\n'
  return { title: 'Quill · 续笔 ' + version, body, changelog: zh.replace(/^###/gm, '####') }
}
