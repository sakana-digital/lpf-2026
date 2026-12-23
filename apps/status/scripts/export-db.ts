/** Only what this script uses: the repo installs no Bun type package. */
declare const Bun: {
  readonly argv: string[]
  write(path: string, data: string): Promise<unknown>
  spawnSync(
    command: string[],
    options: { stderr: 'inherit' },
  ): { exitCode: number | null; stdout: Uint8Array }
}

declare const process: {
  exit(code: number): never
}

const DATABASE = 'happo-sai-status'

// The only types D1 hands back for these tables
type Value = string | number | null
type Row = Record<string, Value>

function query(sql: string, remote: boolean): Row[][] {
  const { exitCode, stdout } = Bun.spawnSync(
    [
      'bunx',
      'wrangler',
      'd1',
      'execute',
      DATABASE,
      remote ? '--remote' : '--local',
      '--json',
      '--command',
      sql,
    ],
    { stderr: 'inherit' },
  )
  const text = new TextDecoder().decode(stdout)
  if (exitCode !== 0) {
    console.error(text)
    process.exit(1)
  }
  return (JSON.parse(text) as { results: Row[] }[]).map(({ results }) => results)
}

const isTimestamp = (column: string) =>
  column.endsWith('_at') || column === 'accept_from' || column === 'accept_until'

const jst = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo',
  dateStyle: 'short',
  timeStyle: 'medium',
})

function toJst(value: Value | undefined): string {
  return typeof value === 'number' ? jst.format(new Date(value * 1000)) : ''
}

function cell(value: Value | undefined): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function toCsv(columns: readonly string[], rows: readonly Row[]): string {
  const header = columns.flatMap((c) => (isTimestamp(c) ? [c, `${c}_jst`] : [c]))
  const lines = rows.map((row) =>
    columns
      .flatMap((c) => (isTimestamp(c) ? [cell(row[c]), toJst(row[c])] : [cell(row[c])]))
      .join(','),
  )
  // The BOM makes Excel read the Japanese text as UTF-8
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`
}

const remote = Bun.argv.slice(2).includes('--remote')
const dir = `export/${remote ? 'remote' : 'local'}`

const [tableRows] = query(
  `SELECT name FROM sqlite_master WHERE type = 'table'
   AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'
   ORDER BY name`,
  remote,
)
const tables = tableRows.map((row) => String(row.name))

// One round trip: each table yields its column list, then its rows
const results = query(
  tables.map((t) => `PRAGMA table_info("${t}"); SELECT * FROM "${t}"`).join('; '),
  remote,
)

await Promise.all(
  tables.map((table, i) => {
    const columns = results[i * 2].map((row) => String(row.name))
    const rows = results[i * 2 + 1]
    console.error(`${table}: ${rows.length} rows`)
    return Bun.write(`${dir}/${table}.csv`, toCsv(columns, rows))
  }),
)

console.error(`Wrote ${dir}/ (git-ignored)`)

export {}
