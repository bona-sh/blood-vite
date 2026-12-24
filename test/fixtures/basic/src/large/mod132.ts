import { calc131 } from "./mod131"
export interface Node132 {
  id: number
  tag: string
  score: number
}

export type Formatter132 = (v: number) => string

export function calc132(x: number): number {
  const base: number = calc131(x) + 132
  return base
}

export function buildNode132(seed: number): Node132 {
  return { id: 132, tag: "large-132", score: calc132(seed) }
}
