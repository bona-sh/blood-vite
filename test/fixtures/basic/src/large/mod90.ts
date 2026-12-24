import { calc89 } from "./mod89"
export interface Node90 {
  id: number
  tag: string
  score: number
}

export type Formatter90 = (v: number) => string

export function calc90(x: number): number {
  const base: number = calc89(x) + 90
  return base
}

export function buildNode90(seed: number): Node90 {
  return { id: 90, tag: "large-90", score: calc90(seed) }
}
