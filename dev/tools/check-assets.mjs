import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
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
const pages = new Set(['README.md', 'README.zh.md', 'docs/DETAIL.en.md'])
const rawRepo = 'https://raw.githubusercontent.com/yugyq/dsh-composer-quill/main/'

// The installed entry point imports these files directly, without a host build.
for (const file of readdirSync(new URL('host/', root))) {
  if (file.endsWith('.js') && !packed.has('host/' + file)) problems.push('Missing host module: ' + file)
}

for (const language of ['zh', 'en']) {
  const { meta } = JSON.parse(read(`locale/${language}.json`))
  if (!packed.has(meta.detail)) {
    problems.push(`locale/${language}.json: detail not packaged: ${meta.detail}`)
  } else {
    pages.add(meta.detail)
  }
}

for (const page of pages) {
  for (const [, image, reference] of read(page).matchAll(/(!?)\[[^\]]*\]\(([^\s)]+)\)/g)) {
    const pathname = reference.split(/[?#]/, 1)[0]
    if (!pathname || pathname.startsWith('//')) continue
    const raw = pathname.startsWith(rawRepo)
    if (!raw && /^[a-z][a-z0-9+.-]*:/i.test(pathname)) continue
    const target = raw
      ? decodeURIComponent(pathname.slice(rawRepo.length))
      : posix.normalize(posix.join(posix.dirname(page), decodeURIComponent(pathname)))
    if (image) gallery.add(target)
    if (!packed.has(target)) problems.push(`${page}: ${image ? 'image' : 'link target'} missing from npm package: ${target}`)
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

// Published READMEs and marketplace manifests still use these repository URLs.
for (const path of ['demo.gif', 'real-history.png', 'real-next.png', 'real-rewrite.png', 'real-tail.png']) {
  if (!existsSync(new URL(`docs/assets/${path}`, root))) problems.push(`Published image missing from the repository: ${path}`)
}

if (!packed.has('docs/assets/social-preview.png')) problems.push('The social preview is missing from the npm package')

if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  process.exitCode = 1
} else {
  console.log(`assets: documentation links, ${gallery.size} gallery images, ${market.length} market screenshots, and published image paths verified`)
}
