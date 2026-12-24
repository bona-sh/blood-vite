import { calc184 } from "./mod184"
export interface Node185 {
  id: number
  tag: string
  score: number
}

export type Formatter185 = (v: number) => string

export function calc185(x: number): number {
  const base: number = calc184(x) + 185
  return base
}

export function buildNode185(seed: number): Node185 {
  return { id: 185, tag: "large-185", score: calc185(seed) }
}
