import { calc92 } from "./mod92"
export interface Node93 {
  id: number
  tag: string
  score: number
}

export type Formatter93 = (v: number) => string

export function calc93(x: number): number {
  const base: number = calc92(x) + 93
  return base
}

export function buildNode93(seed: number): Node93 {
  return { id: 93, tag: "large-93", score: calc93(seed) }
}
