import { calc38 } from "./mod38"
export interface Node39 {
  id: number
  tag: string
  score: number
}

export type Formatter39 = (v: number) => string

export function calc39(x: number): number {
  const base: number = calc38(x) + 39
  return base
}

export function buildNode39(seed: number): Node39 {
  return { id: 39, tag: "large-39", score: calc39(seed) }
}
