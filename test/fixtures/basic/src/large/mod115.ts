import { calc114 } from "./mod114"
export interface Node115 {
  id: number
  tag: string
  score: number
}

export type Formatter115 = (v: number) => string

export function calc115(x: number): number {
  const base: number = calc114(x) + 115
  return base
}

export function buildNode115(seed: number): Node115 {
  return { id: 115, tag: "large-115", score: calc115(seed) }
}
