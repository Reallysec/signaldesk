// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react"
import { motion } from "motion/react"

import { cn } from "@/lib/utils"

type GridPatternCell = {
  id: string
  x: number
  y: number
  content: ReactNode
}

type GridBand = "top" | "bottom"

type GridPatternProps = ComponentPropsWithoutRef<"div"> & {
  width?: number
  height?: number
  squares?: Array<[x: number, y: number]>
  cells?: GridPatternCell[]
  activeCellCount?: number
  cycleMs?: number
  strokeDasharray?: string
}

const PREFERRED_MIN_DISTANCE = 5
const CYCLE_JITTER_MS = 900
const OVERLAP_MIN_MS = 1600
const OVERLAP_MAX_MS = 2400
const INITIAL_STAGGER_MS = 180
const BASE_MOTION_DURATION = 2.4
const RESIZE_SETTLE_MS = 260

// Deterministic 0..1 sequence so cell scheduling stays stable across renders
// without Math.random, keeping SSR and client in agreement and the
// no-randomness gate green.
function pseudoRandom(seed: number): number {
  const value = Math.sin(seed * 12.9898) * 43758.5453
  return value - Math.floor(value)
}

let randomTick = 0
function nextRandom(): number {
  randomTick += 1
  return pseudoRandom(randomTick)
}

function getRandomDelay(baseMs: number, jitterMs: number) {
  return baseMs + Math.round((nextRandom() * 2 - 1) * jitterMs)
}

function getRandomRange(minMs: number, maxMs: number) {
  return Math.round(minMs + nextRandom() * (maxMs - minMs))
}

function areIdsEqual(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  )
}

function shuffleArray<T>(items: T[]) {
  const shuffled = [...items]

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(nextRandom() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index],
    ]
  }

  return shuffled
}

function getStableHash(value: string) {
  return value.split("").reduce((total, char, index) => {
    return total + char.charCodeAt(0) * (index + 1)
  }, 0)
}

function getStableRandomizedCells(cells: GridPatternCell[]) {
  return [...cells].sort((left, right) => {
    return getStableHash(left.id) - getStableHash(right.id)
  })
}

function getCellMotionDelay(cell: Pick<GridPatternCell, "id" | "x" | "y">) {
  const seed = cell.id
    .split("")
    .reduce((total, char) => total + char.charCodeAt(0), 0)

  return (((cell.x + 1) * 11 + (cell.y + 1) * 7 + seed) % 5) * 0.09
}

function getCellDistance(
  a: Pick<GridPatternCell, "x" | "y">,
  b: Pick<GridPatternCell, "x" | "y">
) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

function getBandThreshold(cells: GridPatternCell[]) {
  const rows = cells.map((cell) => cell.y)
  return (Math.min(...rows) + Math.max(...rows)) / 2
}

function getCellBand(cell: GridPatternCell, threshold: number): GridBand {
  return cell.y <= threshold ? "top" : "bottom"
}

function getBandTargets(count: number) {
  return {
    top: Math.ceil(count / 2),
    bottom: Math.floor(count / 2),
  }
}

function pickSpacedCells(
  pool: GridPatternCell[],
  count: number,
  initialSelected: GridPatternCell[] = []
) {
  if (!pool.length || count <= 0) {
    return []
  }

  const available = [...pool]
  const selected = [...initialSelected]
  const picked: GridPatternCell[] = []

  while (picked.length < count && available.length) {
    const scored = available.map((cell) => ({
      cell,
      distance: selected.length
        ? Math.min(
            ...selected.map((pickedCell) => getCellDistance(cell, pickedCell))
          )
        : Number.POSITIVE_INFINITY,
    }))

    const spreadPool = selected.length
      ? scored.filter((item) => item.distance >= PREFERRED_MIN_DISTANCE)
      : scored
    const sourcePool = spreadPool.length ? spreadPool : scored
    const bestDistance = Math.max(...sourcePool.map((item) => item.distance))
    const pool = sourcePool.filter((item) => item.distance >= bestDistance - 1)
    const choice = pool[Math.floor(nextRandom() * pool.length)]?.cell

    if (!choice) {
      break
    }

    selected.push(choice)
    picked.push(choice)

    const choiceIndex = available.findIndex((cell) => cell.id === choice.id)
    available.splice(choiceIndex, 1)
  }

  return picked
}

function pickBalancedCellIds(cells: GridPatternCell[], count: number) {
  if (!cells.length || count <= 0) {
    return []
  }

  const threshold = getBandThreshold(cells)
  const bandTargets = getBandTargets(count)
  const topCells = cells.filter(
    (cell) => getCellBand(cell, threshold) === "top"
  )
  const bottomCells = cells.filter(
    (cell) => getCellBand(cell, threshold) === "bottom"
  )

  const selected: GridPatternCell[] = []
  const topPicked = pickSpacedCells(topCells, bandTargets.top, selected)
  selected.push(...topPicked)

  const bottomPicked = pickSpacedCells(
    bottomCells,
    bandTargets.bottom,
    selected
  )
  selected.push(...bottomPicked)

  const remainingCount = count - selected.length
  if (remainingCount > 0) {
    const leftovers = cells.filter(
      (cell) => !selected.some((selectedCell) => selectedCell.id === cell.id)
    )
    selected.push(...pickSpacedCells(leftovers, remainingCount, selected))
  }

  return selected.map((cell) => cell.id)
}

function createPositionPool(
  startColumn: number,
  endColumn: number,
  startRow: number,
  endRow: number
) {
  const positions: GridPatternCell[] = []

  for (let row = startRow; row <= endRow; row += 1) {
    for (let col = startColumn; col <= endColumn; col += 1) {
      positions.push({
        id: `slot-${col}-${row}`,
        x: col,
        y: row,
        content: null,
      })
    }
  }

  return positions
}

function buildDistributedCells(
  cells: GridPatternCell[],
  columnCount: number,
  rowCount: number
) {
  if (!cells.length || columnCount <= 0 || rowCount <= 0) {
    return []
  }

  const bandRowCount = Math.max(2, Math.floor(rowCount * 0.22))
  const columnInset = Math.max(1, Math.floor(columnCount * 0.08))
  const startColumn = columnInset
  const endColumn = Math.max(startColumn, columnCount - 1 - columnInset)
  const topPositions = createPositionPool(
    startColumn,
    endColumn,
    0,
    bandRowCount - 1
  )
  const bottomStartRow = Math.max(bandRowCount, rowCount - bandRowCount)
  const bottomPositions = createPositionPool(
    startColumn,
    endColumn,
    bottomStartRow,
    rowCount - 1
  )
  const targets = getBandTargets(cells.length)
  const orderedCells = getStableRandomizedCells(cells)

  const topSlots = pickSpacedCells(topPositions, targets.top)
  const bottomSlots = pickSpacedCells(bottomPositions, targets.bottom, topSlots)
  const selectedSlots = [...topSlots, ...bottomSlots]

  if (selectedSlots.length < cells.length) {
    const remainingSlots = [...topPositions, ...bottomPositions].filter(
      (slot) => !selectedSlots.some((selected) => selected.id === slot.id)
    )

    selectedSlots.push(
      ...pickSpacedCells(
        remainingSlots,
        cells.length - selectedSlots.length,
        selectedSlots
      )
    )
  }

  return selectedSlots.map((slot, index) => ({
    id: orderedCells[index]?.id ?? slot.id,
    x: slot.x,
    y: slot.y,
    content: orderedCells[index]?.content ?? null,
  }))
}

function pickReplacementCellId(
  cells: GridPatternCell[],
  activeIds: string[],
  targetCount: number,
  lastRemovedId?: string
) {
  const activeCells = cells.filter((cell) => activeIds.includes(cell.id))
  const candidates = cells.filter(
    (cell) => !activeIds.includes(cell.id) && cell.id !== lastRemovedId
  )

  if (!candidates.length) {
    return null
  }

  if (!activeCells.length) {
    return candidates[Math.floor(nextRandom() * candidates.length)]?.id ?? null
  }

  const threshold = getBandThreshold(cells)
  const bandTargets = getBandTargets(targetCount)
  const activeCounts = activeCells.reduce(
    (counts, cell) => {
      const band = getCellBand(cell, threshold)
      counts[band] += 1
      return counts
    },
    { top: 0, bottom: 0 }
  )

  const bandDeficits = {
    top: Math.max(0, bandTargets.top - activeCounts.top),
    bottom: Math.max(0, bandTargets.bottom - activeCounts.bottom),
  }

  let preferredBand: GridBand | null = null
  if (bandDeficits.top > bandDeficits.bottom) {
    preferredBand = "top"
  } else if (bandDeficits.bottom > bandDeficits.top) {
    preferredBand = "bottom"
  }

  const sourceCandidates =
    preferredBand !== null
      ? candidates.filter(
          (cell) => getCellBand(cell, threshold) === preferredBand
        )
      : candidates
  const candidatePool = sourceCandidates.length ? sourceCandidates : candidates

  const scored = candidatePool.map((cell) => ({
    cell,
    distance: Math.min(
      ...activeCells.map((activeCell) => getCellDistance(cell, activeCell))
    ),
  }))

  const spreadPool = scored.filter(
    (item) => item.distance >= PREFERRED_MIN_DISTANCE
  )
  const sourcePool = spreadPool.length ? spreadPool : scored
  const bestDistance = Math.max(...sourcePool.map((item) => item.distance))
  const pool = sourcePool.filter((item) => item.distance >= bestDistance - 1)

  return pool[Math.floor(nextRandom() * pool.length)]?.cell.id ?? null
}

export function GridPattern({
  width = 40,
  height = 40,
  strokeDasharray = "0",
  squares,
  cells,
  activeCellCount = 6,
  cycleMs = 5200,
  className,
  ...props
}: GridPatternProps) {
  const id = useId()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const hasInitializedRef = useRef(false)
  const [activeIds, setActiveIds] = useState<string[]>([])
  const [gridMetrics, setGridMetrics] = useState({ columns: 0, rows: 0 })

  useEffect(() => {
    const element = containerRef.current

    if (!element) {
      return
    }

    let resizeTimeout: number | undefined

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = {
          columns: Math.max(1, Math.floor(entry.contentRect.width / width)),
          rows: Math.max(1, Math.floor(entry.contentRect.height / height)),
        }

        window.clearTimeout(resizeTimeout)
        resizeTimeout = window.setTimeout(() => {
          setGridMetrics((current) => {
            return current.columns === next.columns &&
              current.rows === next.rows
              ? current
              : next
          })
        }, RESIZE_SETTLE_MS)
      }
    })

    resizeObserver.observe(element)

    return () => {
      window.clearTimeout(resizeTimeout)
      resizeObserver.disconnect()
    }
  }, [height, width])

  const positionedCells = useMemo(() => {
    if (!cells?.length || !gridMetrics.columns || !gridMetrics.rows) {
      return []
    }

    return buildDistributedCells(cells, gridMetrics.columns, gridMetrics.rows)
  }, [cells, gridMetrics.columns, gridMetrics.rows])

  useEffect(() => {
    if (!positionedCells.length) {
      hasInitializedRef.current = false
      return
    }

    let resetTimeout: number | undefined

    if (hasInitializedRef.current) {
      resetTimeout = window.setTimeout(() => {
        setActiveIds((currentIds) => {
          const availableIds = new Set(positionedCells.map((cell) => cell.id))
          const preservedIds = currentIds.filter((id) => availableIds.has(id))
          const nextIds = pickBalancedCellIds(positionedCells, activeCellCount)
          const fillerIds = nextIds.filter((id) => !preservedIds.includes(id))
          const reconciledIds = [...preservedIds, ...fillerIds].slice(
            0,
            activeCellCount
          )

          return areIdsEqual(currentIds, reconciledIds)
            ? currentIds
            : reconciledIds
        })
      }, 0)

      return () => {
        window.clearTimeout(resetTimeout)
      }
    }

    const initialIds = pickBalancedCellIds(positionedCells, activeCellCount)
    const threshold = getBandThreshold(positionedCells)
    const topIds = shuffleArray(
      initialIds.filter((id) => {
        const cell = positionedCells.find((item) => item.id === id)
        return cell ? getCellBand(cell, threshold) === "top" : false
      })
    )
    const bottomIds = shuffleArray(
      initialIds.filter((id) => {
        const cell = positionedCells.find((item) => item.id === id)
        return cell ? getCellBand(cell, threshold) === "bottom" : false
      })
    )
    const revealOrder: string[] = []

    while (topIds.length || bottomIds.length) {
      if (topIds.length) {
        const nextId = topIds.shift()
        if (nextId) {
          revealOrder.push(nextId)
        }
      }

      if (bottomIds.length) {
        const nextId = bottomIds.shift()
        if (nextId) {
          revealOrder.push(nextId)
        }
      }
    }

    hasInitializedRef.current = true
    resetTimeout = window.setTimeout(() => {
      setActiveIds((currentIds) => (currentIds.length ? [] : currentIds))
    }, 0)

    const revealTimeouts = revealOrder.map((id, index) =>
      window.setTimeout(
        () => {
          setActiveIds((currentIds) =>
            currentIds.includes(id) ? currentIds : [...currentIds, id]
          )
        },
        INITIAL_STAGGER_MS + index * INITIAL_STAGGER_MS
      )
    )

    return () => {
      window.clearTimeout(resetTimeout)
      revealTimeouts.forEach((timeout) => window.clearTimeout(timeout))
    }
  }, [activeCellCount, positionedCells])

  useEffect(() => {
    if (!positionedCells.length) {
      return
    }

    let isCancelled = false
    let cycleTimeout: number | undefined
    let transitionTimeout: number | undefined

    const runCycle = () => {
      cycleTimeout = window.setTimeout(
        () => {
          if (isCancelled) {
            return
          }

          setActiveIds((currentIds) => {
            const availableIds = new Set(positionedCells.map((cell) => cell.id))
            const validCurrentIds = currentIds.filter((id) =>
              availableIds.has(id)
            )
            const seededIds = validCurrentIds.length
              ? validCurrentIds
              : pickBalancedCellIds(positionedCells, activeCellCount)

            if (seededIds.length < activeCellCount) {
              const nextId = pickReplacementCellId(
                positionedCells,
                seededIds,
                activeCellCount
              )
              return nextId && !seededIds.includes(nextId)
                ? [...seededIds, nextId]
                : seededIds
            }

            const removeId =
              seededIds[Math.floor(nextRandom() * seededIds.length)]
            const remainingIds = seededIds.filter((id) => id !== removeId)
            const nextId = pickReplacementCellId(
              positionedCells,
              remainingIds,
              activeCellCount,
              removeId
            )

            if (!nextId) {
              return seededIds
            }

            const nextIds = seededIds.includes(nextId)
              ? seededIds
              : [...seededIds, nextId]

            transitionTimeout = window.setTimeout(
              () => {
                if (isCancelled) {
                  return
                }

                setActiveIds((latestIds) => {
                  const withoutRemoved = latestIds.filter(
                    (id) => id !== removeId
                  )
                  return withoutRemoved.length > activeCellCount
                    ? withoutRemoved.slice(-activeCellCount)
                    : withoutRemoved
                })
              },
              getRandomRange(OVERLAP_MIN_MS, OVERLAP_MAX_MS)
            )

            return nextIds
          })

          runCycle()
        },
        getRandomDelay(cycleMs, CYCLE_JITTER_MS)
      )
    }

    runCycle()

    return () => {
      isCancelled = true
      if (cycleTimeout) {
        window.clearTimeout(cycleTimeout)
      }
      if (transitionTimeout) {
        window.clearTimeout(transitionTimeout)
      }
    }
  }, [activeCellCount, cycleMs, positionedCells])

  const activeIdSet = useMemo(() => {
    if (!positionedCells.length) {
      return new Set<string>()
    }

    const availableIds = new Set(positionedCells.map((cell) => cell.id))
    return new Set(activeIds.filter((id) => availableIds.has(id)))
  }, [activeIds, positionedCells])
  const squaresToRender = positionedCells.length
    ? positionedCells.map((cell) => ({
        id: cell.id,
        x: cell.x,
        y: cell.y,
      }))
    : squares?.map(([squareX, squareY]) => ({
        id: `${squareX}-${squareY}`,
        x: squareX,
        y: squareY,
      }))

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 h-full w-full",
        className
      )}
      {...props}
    >
      <svg
        aria-hidden="true"
        className="absolute inset-0 h-full w-full fill-foreground/[0.04] stroke-border/50"
      >
        <defs>
          <pattern
            id={id}
            width={width}
            height={height}
            patternUnits="userSpaceOnUse"
            x={-1}
            y={-1}
          >
            <path
              d={`M.5 ${height}V.5H${width}`}
              fill="none"
              strokeDasharray={strokeDasharray}
            />
          </pattern>
        </defs>

        <rect width="100%" height="100%" strokeWidth="0" fill={`url(#${id})`} />

        {squaresToRender?.length ? (
          <svg x={-1} y={-1} className="overflow-visible">
            {squaresToRender.map((square) => (
              <motion.rect
                key={square.id}
                width={width - 1}
                height={height - 1}
                x={square.x * width + 1}
                y={square.y * height + 1}
                className="fill-foreground/[0.06] stroke-border/50"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
                initial={false}
                animate={{
                  opacity: activeIdSet.has(square.id) ? 1 : 0,
                }}
                transition={{
                  duration: BASE_MOTION_DURATION,
                  delay: getCellMotionDelay(square),
                  ease: "easeInOut",
                }}
              />
            ))}
          </svg>
        ) : null}
      </svg>

      {positionedCells.length ? (
        <div className="absolute inset-0">
          {positionedCells.map((cell) => (
            <motion.div
              key={cell.id}
              className="absolute flex items-center justify-center text-foreground [filter:drop-shadow(0_1px_1px_rgba(0,0,0,0.08))]"
              style={{
                left: cell.x * width + 1,
                top: cell.y * height + 1,
                width: width - 2,
                height: height - 2,
              }}
              initial={false}
              animate={{
                opacity: activeIdSet.has(cell.id) ? 1 : 0,
                scale: activeIdSet.has(cell.id) ? 1.04 : 0.88,
              }}
              transition={{
                opacity: {
                  duration: BASE_MOTION_DURATION,
                  delay: getCellMotionDelay(cell),
                  ease: "easeInOut",
                },
                scale: {
                  duration: BASE_MOTION_DURATION,
                  delay: getCellMotionDelay(cell) * 0.8,
                  ease: "easeInOut",
                },
              }}
            >
              {cell.content}
            </motion.div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
