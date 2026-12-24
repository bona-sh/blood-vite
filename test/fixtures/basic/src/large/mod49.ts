import { calc48 } from "./mod48"
export interface Node49 {
  id: number
  tag: string
  score: number
}

export type Formatter49 = (v: number) => string

export function calc49(x: number): number {
  const base: number = calc48(x) + 49
  return base
}

export function buildNode49(seed: number): Node49 {
  return { id: 49, tag: "large-49", score: calc49(seed) }
}
