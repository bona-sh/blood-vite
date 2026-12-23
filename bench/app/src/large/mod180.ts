import { calc179 } from "./mod179"
export interface Node180 {
  id: number
  tag: string
  score: number
}

export type Formatter180 = (v: number) => string

export function calc180(x: number): number {
  const base: number = calc179(x) + 180
  return base
}

export function buildNode180(seed: number): Node180 {
  return { id: 180, tag: "large-180", score: calc180(seed) }
}
