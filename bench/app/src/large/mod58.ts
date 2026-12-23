import { calc57 } from "./mod57"
export interface Node58 {
  id: number
  tag: string
  score: number
}

export type Formatter58 = (v: number) => string

export function calc58(x: number): number {
  const base: number = calc57(x) + 58
  return base
}

export function buildNode58(seed: number): Node58 {
  return { id: 58, tag: "large-58", score: calc58(seed) }
}
