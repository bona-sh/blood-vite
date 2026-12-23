import { calc61 } from "./mod61"
export interface Node62 {
  id: number
  tag: string
  score: number
}

export type Formatter62 = (v: number) => string

export function calc62(x: number): number {
  const base: number = calc61(x) + 62
  return base
}

export function buildNode62(seed: number): Node62 {
  return { id: 62, tag: "large-62", score: calc62(seed) }
}
