/**
 * A plant in a pot, Yield's own picture: on the yield screen (app/yield) it
 * stands for what the spending account has in the places, from a seed when
 * there is nothing in them to a plant in flower; on Yield's page (app/defi) it
 * stands among the opening words. Each part grows in once, when it first
 * shows, so a plant read bigger grows its new leaves; under reduced motion it
 * stands grown. It is a picture only: the figures beside it say what it means.
 */
import type { CSSProperties } from 'react'

export type PlantStage = 0 | 1 | 2 | 3 | 4

/** The pot's soil line, in the drawing's own units. */
const SOIL = 102

/** Where the stem ends at each stage. */
const STEM_TOP = [SOIL, 82, 66, 50, 38] as const

/** The leaves, lowest first: where each grows from the stem, to which side, how big, and from which stage. */
const LEAVES = [
  { y: 90, side: -1, size: 0.62, from: 1 },
  { y: 88, side: 1, size: 0.62, from: 1 },
  { y: 74, side: -1, size: 0.86, from: 2 },
  { y: 71, side: 1, size: 0.86, from: 2 },
  { y: 58, side: -1, size: 1, from: 3 },
  { y: 55, side: 1, size: 1, from: 3 },
] as const

/** One leaf, growing from (0, 0) to the right and a little up. */
const LEAF = 'M0 0C6-9 19-13 30-7C22 1 11 5 0 0Z'
const VEIN = 'M3-1C11-5 19-7 26-7'

const order = (i: number) => ({ '--i': i }) as CSSProperties

export function Plant({ stage, className }: { stage: PlantStage; className?: string }) {
  const top = STEM_TOP[stage]
  const rise = SOIL - top
  const leaves = LEAVES.filter((leaf) => stage >= leaf.from)
  const bloom = top - 5
  return (
    <svg
      viewBox="20 10 80 140"
      className={className ? `veil-plant ${className}` : 'veil-plant'}
      data-stage={stage}
      aria-hidden="true"
      focusable="false"
    >
      <ellipse className="veil-plant__soil" cx="60" cy={SOIL} rx="30" ry="3.4" />
      {stage === 0 && <ellipse className="veil-plant__seed" cx="60" cy={SOIL - 3} rx="4.6" ry="3.4" />}
      {stage > 0 && (
        // Keyed by stage, so a plant read bigger draws its stem again from the soil.
        <path
          key={stage}
          className="veil-plant__stem"
          pathLength={1}
          d={`M60 ${SOIL + 2}C60 ${SOIL - rise * 0.45} 57 ${top + rise * 0.4} 60 ${top}`}
        />
      )}
      {leaves.map((leaf, i) => (
        <g key={leaf.y} transform={`translate(60 ${leaf.y}) scale(${leaf.side * leaf.size} ${leaf.size}) rotate(-28)`}>
          <g className={leaf.side < 0 ? 'veil-plant__leaf is-back' : 'veil-plant__leaf'} style={order(i)}>
            <path d={LEAF} />
            <path className="veil-plant__vein" d={VEIN} />
          </g>
        </g>
      ))}
      {stage > 0 && stage < 4 && (
        <g key={`tip-${stage}`} transform={`translate(60 ${top}) rotate(-90) scale(0.5)`}>
          <g className="veil-plant__leaf" style={order(leaves.length)}>
            <path d={LEAF} />
          </g>
        </g>
      )}
      {stage === 4 && (
        <g className="veil-plant__bloom" style={order(leaves.length)}>
          {[0, 60, 120, 180, 240, 300].map((turn) => (
            <ellipse key={turn} cx="60" cy={bloom - 6} rx="4" ry="6.5" transform={`rotate(${turn} 60 ${bloom})`} />
          ))}
          <circle className="veil-plant__heart" cx="60" cy={bloom} r="3.6" />
        </g>
      )}
      <path className="veil-plant__pot" d="M34 112H86L80 146H40Z" />
      <rect className="veil-plant__rim" x="28" y={SOIL} width="64" height="12" rx="3" />
    </svg>
  )
}
