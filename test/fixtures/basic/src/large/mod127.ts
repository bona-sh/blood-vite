import { calc126 } from "./mod126"
export interface Node127 {
  id: number
  tag: string
  score: number
}

export type Formatter127 = (v: number) => string

export function calc127(x: number): number {
  const base: number = calc126(x) + 127
  return base
}

export function buildNode127(seed: number): Node127 {
  return { id: 127, tag: "large-127", score: calc127(seed) }
}
