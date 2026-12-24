import { calc96 } from "./mod96"
export interface Node97 {
  id: number
  tag: string
  score: number
}

export type Formatter97 = (v: number) => string

export function calc97(x: number): number {
  const base: number = calc96(x) + 97
  return base
}

export function buildNode97(seed: number): Node97 {
  return { id: 97, tag: "large-97", score: calc97(seed) }
}
