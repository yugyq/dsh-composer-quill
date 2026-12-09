import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../../', import.meta.url)
const read = (name) => readFileSync(new URL(name, root), 'utf8')
const packOutput = execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--dry-run', '--json',
], { cwd: fileURLToPath(root), encoding: 'utf8' })
const pack = JSON.parse(packOutput)
const packed = new Set((Array.isArray(pack) ? pack[0] : pack['dsh-composer-quill']).files.map(({ path }) => path))
const gallery = new Set()
const problems = []

for (const page of ['README.md', 'README.en.md', 'docs/DETAIL.md']) {
  for (const [, reference] of read(page).matchAll(/!\[[^\]]*\]\(([^\s)]+)\)/g)) {
    if (/^[a-z]+:/i.test(reference)) continue
    const image = posix.normalize(posix.join(posix.dirname(page), decodeURI(reference)))
    gallery.add(image)
    if (!existsSync(new URL(image, root))) problems.push(`${page}: missing image ${image}`)
    if (!packed.has(image)) problems.push(`${page}: image missing from npm package: ${image}`)
  }
}

const market = JSON.parse(read('screenshots.json'))
if (!Array.isArray(market) || market.length === 0 || new Set(market).size !== market.length) {
  problems.push('screenshots.json must list unique screenshots')
} else {
  for (const image of market) {
    if (!gallery.has(image)) problems.push(`screenshots.json: image not in the current gallery: ${image}`)
    if (!packed.has(image)) problems.push(`screenshots.json: image missing from npm package: ${image}`)
  }
}

for (const language of ['zh', 'en']) {
  const { meta } = JSON.parse(read(`locale/${language}.json`))
  if (!packed.has(meta.detail)) problems.push(`locale/${language}.json: detail not packaged: ${meta.detail}`)
}

if (!packed.has('docs/assets/social-preview.png')) problems.push('The social preview is missing from the npm package')

if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  process.exitCode = 1
} else {
  console.log(`assets: ${gallery.size} gallery images and ${market.length} market screenshots are packaged`)
}
