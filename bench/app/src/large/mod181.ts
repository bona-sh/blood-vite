import { calc180 } from "./mod180"
export interface Node181 {
  id: number
  tag: string
  score: number
}

export type Formatter181 = (v: number) => string

export function calc181(x: number): number {
  const base: number = calc180(x) + 181
  return base
}

export function buildNode181(seed: number): Node181 {
  return { id: 181, tag: "large-181", score: calc181(seed) }
}
