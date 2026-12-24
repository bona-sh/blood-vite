import { calc135 } from "./mod135"
export interface Node136 {
  id: number
  tag: string
  score: number
}

export type Formatter136 = (v: number) => string

export function calc136(x: number): number {
  const base: number = calc135(x) + 136
  return base
}

export function buildNode136(seed: number): Node136 {
  return { id: 136, tag: "large-136", score: calc136(seed) }
}
