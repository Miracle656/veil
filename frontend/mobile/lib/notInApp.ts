/**
 * Pages a link can still name that are not in this app.
 *
 * Nothing inside the app leads to them. A link from outside, or a notification,
 * may: those land on /not-here, which says honestly where the thing is and
 * leads Home. Pure string handling, because lib/deepLinks.ts uses it while the
 * app is starting.
 */

type NotInApp = {
  /** What it is called at the start of a sentence. */
  name: string;
  /** For the verb: "Private payments are", "Betting is". */
  many?: boolean;
  /** In the Veil web wallet, or nowhere in Veil. */
  where: 'web' | 'nowhere';
};

export const NOT_IN_APP: Record<string, NotInApp> = {
  '/data': { name: 'Mobile data', where: 'nowhere' },
  '/power': { name: 'Electricity', where: 'nowhere' },
  '/electricity': { name: 'Electricity', where: 'nowhere' },
  '/tv': { name: 'TV payments', many: true, where: 'nowhere' },
  '/cabletv': { name: 'TV payments', many: true, where: 'nowhere' },
  '/bills': { name: 'Bill payments', many: true, where: 'nowhere' },
  '/betting': { name: 'Betting', where: 'nowhere' },
  '/vault': { name: 'The vault', where: 'web' },
  '/privacy': { name: 'Private payments', many: true, where: 'web' },
  '/privacy/send': { name: 'Private payments', many: true, where: 'web' },
  '/privacy/shield': { name: 'Private payments', many: true, where: 'web' },
  '/privacy/unshield': { name: 'Private payments', many: true, where: 'web' },
};

function lookUp(path: string): NotInApp | null {
  return Object.prototype.hasOwnProperty.call(NOT_IN_APP, path) ? NOT_IN_APP[path] : null;
}

/** Where a link to `path` goes instead, or null when the path is not one of these. */
export function notHereRoute(path: string): string | null {
  const bare = path.split(/[?#]/)[0] ?? '';
  return lookUp(bare) ? `/not-here?page=${encodeURIComponent(bare.slice(1))}` : null;
}

/** What the screen says. `page` came with a link, so anything unknown gets the plain words. */
export function notInAppWords(page: string | undefined): { title: string; body: string } {
  const found = page ? lookUp(`/${page}`) : null;
  if (!found) {
    return { title: 'This page is not in Veil', body: 'Nothing was opened and nothing was paid.' };
  }
  const { name, many, where } = found;
  const verb = many ? 'are' : 'is';
  if (where === 'web') {
    return {
      title: `${name} ${verb} in the Veil web wallet`,
      body: 'Open app.useveilapp.xyz in your browser to get there. Nothing was opened or moved here.',
    };
  }
  return {
    title: `${name} ${verb} not in Veil`,
    body: 'Veil does not offer this. Nothing was opened and nothing was paid.',
  };
}
