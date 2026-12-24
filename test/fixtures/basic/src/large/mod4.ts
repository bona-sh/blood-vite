import { calc3 } from "./mod3"
export interface Node4 {
  id: number
  tag: string
  score: number
}

export type Formatter4 = (v: number) => string

export function calc4(x: number): number {
  const base: number = calc3(x) + 4
  return base
}

export function buildNode4(seed: number): Node4 {
  return { id: 4, tag: "large-4", score: calc4(seed) }
}
