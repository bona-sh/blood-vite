import { calc84 } from "./mod84"
export interface Node85 {
  id: number
  tag: string
  score: number
}

export type Formatter85 = (v: number) => string

export function calc85(x: number): number {
  const base: number = calc84(x) + 85
  return base
}

export function buildNode85(seed: number): Node85 {
  return { id: 85, tag: "large-85", score: calc85(seed) }
}
