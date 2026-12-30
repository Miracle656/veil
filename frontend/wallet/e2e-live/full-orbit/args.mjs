/** What was asked for on the command line. Imports nothing, so that it can be tested without a browser. */

export const LIVE = 'https://app.useveilapp.xyz'

/**
 * @param {string[]} argv the words after the command
 * @param {string[]} known the pages there are, in the order they are shown
 * @returns {{ url: string, pages: string[], watch: boolean } | { error: string }}
 */
export function readArgs(argv, known) {
  const usage = `Usage: npm run demo -- [address] [--only ${known.join(',')}] [--watch]`
  let url = LIVE
  let pages = known
  let watch = false
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]
    if (word === '--watch') {
      watch = true
    } else if (word === '--only') {
      pages = (argv[++i] ?? '').split(',').filter(Boolean)
      const other = pages.filter((page) => !known.includes(page))
      if (!pages.length || other.length) return { error: `--only takes ${known.join(', ')}.\n${usage}` }
    } else if (/^https?:\/\//.test(word)) {
      url = word.replace(/\/+$/, '')
    } else {
      return { error: `I don't know "${word}".\n${usage}` }
    }
  }
  return { url, pages, watch }
}
