import { calc197 } from "./mod197"
export interface Node198 {
  id: number
  tag: string
  score: number
}

export type Formatter198 = (v: number) => string

export function calc198(x: number): number {
  const base: number = calc197(x) + 198
  return base
}

export function buildNode198(seed: number): Node198 {
  return { id: 198, tag: "large-198", score: calc198(seed) }
}
