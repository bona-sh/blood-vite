import { calc185 } from "./mod185"
export interface Node186 {
  id: number
  tag: string
  score: number
}

export type Formatter186 = (v: number) => string

export function calc186(x: number): number {
  const base: number = calc185(x) + 186
  return base
}

export function buildNode186(seed: number): Node186 {
  return { id: 186, tag: "large-186", score: calc186(seed) }
}
