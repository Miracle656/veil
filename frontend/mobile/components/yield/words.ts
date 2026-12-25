import { formatAmount, formatUnits, type PlaceLabel, type PlaceNow } from '../../services/yield';

/** "4.00"; a sum under half a cent as it is, so it is never called 0. */
export const sum = (units: bigint): string => (units > 0n && units < 50_000n ? formatUnits(units) : formatAmount(units));
export const percent = (rate: number): string => `${(rate * 100).toFixed(2)}%`;
/** A third of a phone is not wide enough for "DeFindex USDC vault". */
export const shortName = (name: string): string => name.replace(/ USDC vault$/, '');
/** "5:07 PM", in the phone's own time. */
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export interface Known {
  id: PlaceLabel['id'];
  name: string;
  /** Null while it is read. */
  value: string | null;
  /** Something a person should look at first. */
  warn: boolean;
  label: PlaceLabel | null;
}

const NAMES: readonly [PlaceLabel['id'], string][] = [
  ['lent-out', 'Lent out now'],
  ['size', 'Free to take out'],
  ['who-can-change', 'Who can change it'],
  ['oracle', 'Price against the guard'],
  ['audits', 'Checked by'],
  ['safety-fund', 'Safety fund'],
  ['code-hash', 'Its code'],
  ['money-goes', 'Where it goes'],
  ['listed', 'Who lists it'],
];

/** From this far on, a price is called out: 5%. */
const FAR = 5;

/** The answer of a label in a few words; the whole of it is in its sheet. */
function answer({ id, title }: PlaceLabel, mainnet: boolean): { value: string; warn: boolean } {
  const plain = (value: string) => ({ value, warn: false });
  if (id === 'oracle') {
    const [, size, side] = /([\d.,]+)% (above|below)/.exec(title) ?? [];
    if (size) return { value: `${side === 'above' ? '+' : '−'}${size}%`, warn: Number(size.replace(/,/g, '')) >= FAR };
    return plain(/matches/.test(title) ? 'The same' : 'Nothing to compare');
  }
  if (id === 'who-can-change') {
    if (/code included/.test(title)) return plain('One key, code too');
    return plain(/^One key/.test(title) ? 'One key' : title.replace(/^Its admin( is)? /, '').replace(/^\w/, (c) => c.toUpperCase()));
  }
  if (id === 'audits') return plain(title.replace(/^Audited: /, '').replace(/; its pool:.*/, ''));
  if (id === 'safety-fund') return plain(title.replace(/^Safety fund(: | takes )/, '').replace(/^Its safety fund is /, '').replace(/^\w/, (c) => c.toUpperCase()));
  if (id === 'code-hash') return { value: /matches/.test(title) ? 'As published' : 'Not as published', warn: !/matches/.test(title) };
  if (id === 'money-goes') return plain(/borrowers/.test(title) ? 'To its borrowers' : title);
  if (id === 'listed') return { value: title.replace(/^(On|Deployed by) /, '').replace(/^\w/, (c) => c.toUpperCase()), warn: mainnet && /^Not/.test(title) };
  return plain(title);
}

/** The lines of "How Veil knows" for a place. What the place itself says is there at once; the rest when its labels are read. */
export function linesOf(now: PlaceNow, labels: PlaceLabel[] | null, mainnet: boolean): Known[] {
  const { figures } = now.venue;
  return NAMES.flatMap(([id, usual]): Known[] => {
    const label = labels?.find((one) => one.id === id) ?? null;
    // A label that this kind of place does not have has no line; while they are read, only those every place has.
    if (!label && (labels || id === 'listed')) return [];
    const name = id === 'oracle' && mainnet ? 'Price against RedStone' : usual;
    const read = { id, name, label, warn: false };
    if (id === 'lent-out' && figures) return [{ ...read, value: percent(figures.lentOut) }];
    if (id === 'size' && figures) return [{ ...read, value: `${formatAmount(figures.free)} USDC` }];
    if (!label) return [{ ...read, value: null }];
    if (label.unread) return [{ ...read, value: 'Not read' }];
    return [{ ...read, ...answer(label, mainnet) }];
  });
}
