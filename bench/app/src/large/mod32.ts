import { calc31 } from "./mod31"
export interface Node32 {
  id: number
  tag: string
  score: number
}

export type Formatter32 = (v: number) => string

export function calc32(x: number): number {
  const base: number = calc31(x) + 32
  return base
}

export function buildNode32(seed: number): Node32 {
  return { id: 32, tag: "large-32", score: calc32(seed) }
}
