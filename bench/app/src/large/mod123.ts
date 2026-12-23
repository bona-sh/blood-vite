import { calc122 } from "./mod122"
export interface Node123 {
  id: number
  tag: string
  score: number
}

export type Formatter123 = (v: number) => string

export function calc123(x: number): number {
  const base: number = calc122(x) + 123
  return base
}

export function buildNode123(seed: number): Node123 {
  return { id: 123, tag: "large-123", score: calc123(seed) }
}
