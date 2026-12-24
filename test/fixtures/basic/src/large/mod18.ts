import { calc17 } from "./mod17"
export interface Node18 {
  id: number
  tag: string
  score: number
}

export type Formatter18 = (v: number) => string

export function calc18(x: number): number {
  const base: number = calc17(x) + 18
  return base
}

export function buildNode18(seed: number): Node18 {
  return { id: 18, tag: "large-18", score: calc18(seed) }
}
