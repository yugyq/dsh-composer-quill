import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { formatReleaseNotes } from './release-notes.mjs'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (name) => readFileSync(join(root, name), 'utf8')
const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const defaultNotes = 'docs/releases/UNRELEASED.md'
const npm = process.env.npm_execpath
const run = (program, args) => execFileSync(program, args, { cwd: root, stdio: 'inherit' })

function prepare() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' },
    notes: { type: 'string' },
    from: { type: 'string' },
    dsh: { type: 'string' },
    python: { type: 'string', default: 'python' },
    'live-model': { type: 'boolean' },
    fresh: { type: 'boolean' },
  } })
  if (values.help) {
    console.log('npm run release:prepare -- <version> [--notes <file>] [--from <version>] [--dsh <launcher>] [--python <executable>] [--live-model] [--fresh]')
    return
  }
  const [target] = positionals
  if (positionals.length !== 1 || !stable.test(target)) throw new Error('Pass one stable release version, such as 0.33.30')
  if (!npm) throw new Error('Run this script through npm run release:prepare')

  const pkg = JSON.parse(read('package.json'))
  const previous = pkg.version
  const semverOrder = (left, right) => left.localeCompare(right, 'en', { numeric: true })
  if (!stable.test(previous) || semverOrder(previous, target) >= 0) {
    throw new Error(`The target must be newer than the current stable version ${previous}`)
  }
  const prior = values.from ?? previous
  if (!stable.test(prior) || semverOrder(prior, target) >= 0) {
    throw new Error('The installed comparison version must be a stable version older than the target')
  }
  if (values.fresh && values.from) throw new Error('Use either --fresh or --from, not both')
  const notes = `docs/releases/RELEASE_NOTES_${target}.md`
  const changelog = read('CHANGELOG.md')
  if (existsSync(join(root, notes)) || changelog.split(/\r?\n/).includes(`### ${target}`)) {
    throw new Error(`Release notes for ${target} already exist`)
  }
  const notesPath = values.notes ? resolve(process.env.INIT_CWD ?? root, values.notes) : join(root, defaultNotes)
  if (!existsSync(notesPath)) throw new Error(`Add release notes in ${notesPath} or pass --notes <file>`)
  const release = formatReleaseNotes(target, readFileSync(notesPath, 'utf8'))

  const lock = JSON.parse(read('package-lock.json'))
  const prelude = read('client/prelude.js')
  const buildStamp = `const BUILD = '${previous}'`
  if (lock.version !== previous || lock.packages?.['']?.version !== previous || !prelude.includes(buildStamp)) {
    throw new Error('The existing package versions and source build stamp disagree')
  }
  pkg.version = target
  lock.version = target
  lock.packages[''].version = target
  const format = (data) => JSON.stringify(data, null, 2) + '\n'
  const changes = new Map([
    ['package.json', format(pkg)],
    ['package-lock.json', format(lock)],
    ['client/prelude.js', prelude.replace(buildStamp, `const BUILD = '${target}'`)],
    ['CHANGELOG.md', `### ${target}\n\n${release.changelog}\n\n${changelog}`],
    [notes, release.body],
  ])
  for (const file of ['ARCHITECTURE', 'DEVELOPMENT', 'PROTOCOL', 'REQUEST_STATE_MACHINE', 'REQUEST_TRIGGERS']) {
    const name = `docs/${file}.md`
    let contents = read(name).replace(/^(> 适用版本：)[\d.]+/m, (_, prefix) => prefix + target)
    if (file === 'DEVELOPMENT') contents = contents.replace(/--from [\d.]+ --to [\d.]+/, `--from ${prior} --to ${target}`)
    changes.set(name, contents)
  }

  const originals = new Map([...changes.keys(), 'client.js'].map((name) => [
    name, existsSync(join(root, name)) ? readFileSync(join(root, name)) : null,
  ]))
  const destination = mkdtempSync(join(tmpdir(), 'quill-release-'))
  const archive = join(destination, `${pkg.name}-${target}.tgz`)
  try {
    for (const [name, contents] of changes) writeFileSync(join(root, name), contents)
    run(process.execPath, [npm, 'run', 'build:client'])
    run(process.execPath, [npm, 'run', 'check:version'])
    run(process.execPath, [npm, 'run', 'check:assets'])
    run(process.execPath, [npm, 'pack', '--pack-destination', destination])
    const verify = ['dev/verify/verify_installed.py', '--to', target, '--package', archive]
    if (!values.fresh) verify.push('--from', prior)
    if (values.dsh) verify.push('--dsh', resolve(process.env.INIT_CWD ?? root, values.dsh))
    if (values['live-model']) verify.push('--live-model')
    run(values.python, verify)
    if (notesPath === join(root, defaultNotes)) rmSync(notesPath)
  } catch (error) {
    for (const [name, contents] of originals) {
      if (contents === null) rmSync(join(root, name), { force: true })
      else writeFileSync(join(root, name), contents)
    }
    rmSync(destination, { recursive: true, force: true })
    throw error
  }
  console.log(`Prepared ${target}: ${archive}`)
  console.log(`gh release create v${target} --verify-tag --title "${release.title}" --notes-file ${notes}`)
}

try {
  prepare()
} catch (error) {
  console.error(`release:prepare: ${error.message}`)
  process.exitCode = 1
}
